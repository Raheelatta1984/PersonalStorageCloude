"""Single-node storage core for REQ-005/006; not an HTTP service.

Callers MUST authenticate and authorize owner identifiers before using this API.
The SQLite catalog belongs on a local filesystem with reliable SQLite locking;
object_dir may be a separately mounted, dedicated NAS directory. This module
is not a substitute for a tested backup and recovery strategy.
"""
from contextlib import closing
from dataclasses import dataclass
import hashlib
import os
import shutil
from pathlib import Path
import sqlite3
import uuid


class StorageError(Exception):
    """Base error for storage operations."""


class UnknownOwner(StorageError):
    pass


class QuotaExceeded(StorageError):
    pass


class DuplicateFile(StorageError):
    pass


class SizeMismatch(StorageError):
    pass


class FileNotFound(StorageError):
    pass


class RequestNotFound(StorageError):
    pass


@dataclass(frozen=True)
class StoredFile:
    id: str
    name: str
    size: int
    sha256: str


def _owner(value):
    # Canonical UUIDs prevent alternate owner representations.
    try:
        result = str(uuid.UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise ValueError('owner must be a UUID') from None
    if result != value:
        raise ValueError('owner must be a canonical lowercase UUID')
    return result


def _bytes(value, name):
    # SQLite INTEGER is signed 64-bit. Reject bool despite it being an int.
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 2**63 - 1:
        raise ValueError(f'{name} must be a non-negative signed 64-bit integer')


def _name(value):
    if (not isinstance(value, str) or not value or value in ('.', '..')
            or '/' in value or '\\' in value or any(ord(c) < 32 or ord(c) == 127 for c in value)
            or len(value.encode('utf-8')) > 255):
        raise ValueError('name must be a single non-empty filename of at most 255 UTF-8 bytes')
    return value


class FileStore:
    """Storage primitives with per-owner quota reservations and deduplication.

    Only one service deployment should use a catalog and object directory. A
    process crash can leave pending reservations and orphan objects; see the
    recovery notes before using this with real data.
    """

    def __init__(self, catalog_path, object_dir):
        self.catalog_path = str(catalog_path)
        self.object_dir = Path(object_dir)
        if not self.object_dir.is_dir():
            raise ValueError('object directory must already exist')
        with closing(self._connect()) as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS owners (
                    id TEXT PRIMARY KEY,
                    limit_bytes INTEGER NOT NULL CHECK(limit_bytes >= 0)
                );
                CREATE TABLE IF NOT EXISTS files (
                    id TEXT PRIMARY KEY,
                    owner_id TEXT NOT NULL REFERENCES owners(id),
                    name TEXT NOT NULL,
                    size INTEGER NOT NULL CHECK(size >= 0),
                    sha256 TEXT,
                    state TEXT NOT NULL CHECK(state IN ('pending', 'ready'))
                );
                CREATE UNIQUE INDEX IF NOT EXISTS unique_owner_digest
                    ON files(owner_id, sha256) WHERE state = 'ready';
                CREATE INDEX IF NOT EXISTS owner_state ON files(owner_id, state);
                CREATE TABLE IF NOT EXISTS quota_requests (
                    id TEXT PRIMARY KEY,
                    owner_id TEXT NOT NULL REFERENCES owners(id),
                    requested_bytes INTEGER NOT NULL CHECK(requested_bytes >= 0),
                    state TEXT NOT NULL CHECK(state IN ('pending', 'approved')),
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                    decided_at TEXT,
                    decided_by TEXT
                );
                CREATE TABLE IF NOT EXISTS admin_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    actor_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    value_bytes INTEGER NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                );
            ''')

    def _connect(self):
        db = sqlite3.connect(self.catalog_path, timeout=30, isolation_level=None)
        db.execute('PRAGMA foreign_keys = ON')
        return db

    def set_quota(self, owner_id, limit_bytes):
        """Provision or change an allocation. Restrict to authorized admins."""
        owner_id = _owner(owner_id)
        _bytes(limit_bytes, 'limit_bytes')
        with closing(self._connect()) as db:
            db.execute('INSERT INTO owners(id, limit_bytes) VALUES (?, ?) '
                       'ON CONFLICT(id) DO UPDATE SET limit_bytes=excluded.limit_bytes',
                       (owner_id, limit_bytes))

    def usage(self, owner_id):
        owner_id = _owner(owner_id)
        with closing(self._connect()) as db:
            row = db.execute('SELECT limit_bytes FROM owners WHERE id=?', (owner_id,)).fetchone()
            if row is None:
                raise UnknownOwner()
            totals = db.execute("SELECT state, COALESCE(SUM(size), 0) FROM files WHERE owner_id=? GROUP BY state", (owner_id,)).fetchall()
            states = dict(totals)
            return {'limit_bytes': row[0], 'used_bytes': states.get('ready', 0), 'reserved_bytes': states.get('pending', 0)}

    def health_snapshot(self):
        """Collect read-only service checks; no inference about NAS health."""
        with closing(self._connect()) as db:
            catalog_check = db.execute('PRAGMA quick_check').fetchone()[0]
            counts = dict(db.execute('SELECT state, count(*) FROM files GROUP BY state').fetchall())
        try:
            stats = shutil.disk_usage(self.object_dir)
            filesystem = {'available': True, 'total_bytes': stats.total, 'free_bytes': stats.free}
        except OSError:
            filesystem = {'available': False, 'total_bytes': None, 'free_bytes': None}
        return {'catalog_ok': catalog_check == 'ok', 'object_filesystem': filesystem,
                'ready_files': counts.get('ready', 0), 'pending_uploads': counts.get('pending', 0),
                'nas_health_verified': False}

    def request_quota(self, owner_id, requested_bytes):
        owner_id = _owner(owner_id)
        _bytes(requested_bytes, 'requested_bytes')
        request_id = str(uuid.uuid4())
        with closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute('SELECT 1 FROM owners WHERE id=?', (owner_id,)).fetchone() is None:
                raise UnknownOwner()
            db.execute("INSERT INTO quota_requests(id, owner_id, requested_bytes, state) VALUES (?, ?, ?, 'pending')", (request_id, owner_id, requested_bytes))
            db.commit()
        return request_id

    def owner_requests(self, owner_id):
        owner_id = _owner(owner_id)
        with closing(self._connect()) as db:
            return [dict(zip(('id', 'requested_bytes', 'state', 'created_at', 'decided_at'), row))
                    for row in db.execute('SELECT id, requested_bytes, state, created_at, decided_at FROM quota_requests WHERE owner_id=? ORDER BY rowid DESC LIMIT 100', (owner_id,))]

    def admin_owners(self):
        with closing(self._connect()) as db:
            return [dict(zip(('owner_id', 'limit_bytes', 'used_bytes', 'reserved_bytes'), row))
                    for row in db.execute("""SELECT o.id, o.limit_bytes,
                        COALESCE(SUM(CASE WHEN f.state='ready' THEN f.size ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN f.state='pending' THEN f.size ELSE 0 END), 0)
                        FROM owners o LEFT JOIN files f ON f.owner_id=o.id
                        GROUP BY o.id, o.limit_bytes ORDER BY o.id LIMIT 1000""")]

    def admin_requests(self):
        with closing(self._connect()) as db:
            return [dict(zip(('id', 'owner_id', 'requested_bytes', 'created_at'), row))
                    for row in db.execute("SELECT id, owner_id, requested_bytes, created_at FROM quota_requests WHERE state='pending' ORDER BY rowid LIMIT 1000")]

    def admin_set_quota(self, actor_id, owner_id, limit_bytes):
        actor_id, owner_id = _owner(actor_id), _owner(owner_id)
        _bytes(limit_bytes, 'limit_bytes')
        with closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute('INSERT INTO owners(id, limit_bytes) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET limit_bytes=excluded.limit_bytes', (owner_id, limit_bytes))
            db.execute("INSERT INTO admin_events(actor_id, action, target_id, value_bytes) VALUES (?, 'set_quota', ?, ?)", (actor_id, owner_id, limit_bytes))
            db.commit()

    def approve_quota_request(self, actor_id, request_id):
        actor_id, request_id = _owner(actor_id), _owner(request_id)
        with closing(self._connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute("SELECT owner_id, requested_bytes FROM quota_requests WHERE id=? AND state='pending'", (request_id,)).fetchone()
            if row is None:
                raise RequestNotFound()
            db.execute('UPDATE owners SET limit_bytes=? WHERE id=?', (row[1], row[0]))
            db.execute("UPDATE quota_requests SET state='approved', decided_by=?, decided_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?", (actor_id, request_id))
            db.execute("INSERT INTO admin_events(actor_id, action, target_id, value_bytes) VALUES (?, 'approve_quota_request', ?, ?)", (actor_id, row[0], row[1]))
            db.commit()

    def admin_events(self):
        with closing(self._connect()) as db:
            return [dict(zip(('id', 'actor_id', 'action', 'target_id', 'value_bytes', 'created_at'), row))
                    for row in db.execute('SELECT id, actor_id, action, target_id, value_bytes, created_at FROM admin_events ORDER BY id DESC LIMIT 100')]

    def put(self, owner_id, name, stream, size):
        """Reserve quota and stream a file; reject duplicate bytes per owner.

        A pending reservation counts towards quota until the write completes.
        Caller-provided size is verified against the actual stream length.
        """
        owner_id = _owner(owner_id)
        name = _name(name)
        _bytes(size, 'size')
        file_id = str(uuid.uuid4())
        temp = self.object_dir / (file_id + '.pending')
        final = self.object_dir / file_id
        reserved = False
        created_temp = False
        moved_to_final = False
        committed = False
        try:
            with closing(self._connect()) as db:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT limit_bytes FROM owners WHERE id=?', (owner_id,)).fetchone()
                if row is None:
                    raise UnknownOwner()
                used = db.execute('SELECT COALESCE(SUM(size), 0) FROM files WHERE owner_id=?', (owner_id,)).fetchone()[0]
                if size > row[0] - used:
                    raise QuotaExceeded()
                db.execute("INSERT INTO files(id, owner_id, name, size, state) VALUES (?, ?, ?, ?, 'pending')", (file_id, owner_id, name, size))
                db.commit()
                reserved = True

            digest = hashlib.sha256()
            remaining = size
            # exclusive creation avoids replacing an existing object on ID collision
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            created_temp = True
            with os.fdopen(fd, 'wb') as output:
                while remaining:
                    chunk = stream.read(min(1024 * 1024, remaining))
                    if not isinstance(chunk, bytes) or not chunk or len(chunk) > remaining:
                        raise SizeMismatch()
                    output.write(chunk)
                    digest.update(chunk)
                    remaining -= len(chunk)
                # Detect a stream longer than the declared size too.
                if stream.read(1):
                    raise SizeMismatch()
                output.flush()
                os.fsync(output.fileno())
            sha256 = digest.hexdigest()
            # Hard-link creation is no-clobber and keeps the pending path until
            # the database transaction succeeds. Requires filesystem support.
            os.link(temp, final)
            moved_to_final = True
            with closing(self._connect()) as db:
                try:
                    db.execute("UPDATE files SET state='ready', sha256=? WHERE id=? AND state='pending'", (sha256, file_id))
                except sqlite3.IntegrityError as exc:
                    raise DuplicateFile() from exc
            committed = True
            return StoredFile(file_id, name, size, sha256)
        finally:
            if created_temp:
                temp.unlink(missing_ok=True)
            if not committed:
                if moved_to_final:
                    final.unlink(missing_ok=True)
                if reserved:
                    with closing(self._connect()) as db:
                        db.execute("DELETE FROM files WHERE id=? AND state='pending'", (file_id,))

    def list_files(self, owner_id):
        owner_id = _owner(owner_id)
        with closing(self._connect()) as db:
            return [StoredFile(*row) for row in db.execute(
                "SELECT id, name, size, sha256 FROM files WHERE owner_id=? AND state='ready' ORDER BY rowid", (owner_id,))]

    def open_file(self, owner_id, file_id):
        """Open a file visible to this owner. Caller must close the returned stream."""
        owner_id = _owner(owner_id)
        _owner(file_id)
        with closing(self._connect()) as db:
            row = db.execute("SELECT id, name, size, sha256 FROM files WHERE owner_id=? AND id=? AND state='ready'", (owner_id, file_id)).fetchone()
        if row is None:
            raise FileNotFound()
        return StoredFile(*row), (self.object_dir / row[0]).open('rb')
