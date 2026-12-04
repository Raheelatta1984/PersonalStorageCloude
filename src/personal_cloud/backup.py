"""Offline, non-overwriting storage snapshots for disposable testing.

All application writers MUST be stopped. The confirmation flag is an operator
attestation, not a technical lock. Snapshots are not encrypted or authenticated.
"""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import uuid


class BackupError(Exception):
    pass


def _database(path):
    path = Path(path).resolve(strict=True)
    return sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)


def _digest(path):
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def _inventory(db):
    if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
        raise BackupError('Catalog integrity check failed')
    if db.execute('PRAGMA foreign_key_check').fetchone() is not None:
        raise BackupError('Catalog foreign key check failed')
    if db.execute("SELECT count(*) FROM files WHERE state != 'ready'").fetchone()[0]:
        raise BackupError('Catalog contains pending uploads; resolve them before backup')
    rows = db.execute('SELECT id, size, sha256 FROM files').fetchall()
    for file_id, size, digest in rows:
        try:
            if str(uuid.UUID(file_id)) != file_id:
                raise ValueError()
        except (ValueError, TypeError, AttributeError):
            raise BackupError('Invalid object ID in catalog') from None
        if not isinstance(size, int) or size < 0 or not isinstance(digest, str) or len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest):
            raise BackupError('Invalid object metadata in catalog')
    return rows


def _copy_object(source, destination, size, expected):
    # No path from file metadata is used. Reject symlinks and non-regular files.
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(source, flags)
    with os.fdopen(fd, 'rb') as incoming:
        info = os.fstat(incoming.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size != size:
            raise BackupError('Object is not a regular file of the expected size')
        digest = hashlib.sha256()
        outfd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(outfd, 'wb') as output:
            for chunk in iter(lambda: incoming.read(1024 * 1024), b''):
                output.write(chunk)
                digest.update(chunk)
            output.flush()
            os.fsync(output.fileno())
        if digest.hexdigest() != expected:
            raise BackupError('Object content does not match catalog digest')


def create_snapshot(catalog_path, object_dir, destination, *, writers_stopped=False):
    if not writers_stopped:
        raise BackupError('Stop all writers and explicitly confirm before snapshotting')
    catalog = Path(catalog_path).resolve(strict=True)
    objects = Path(object_dir).resolve(strict=True)
    destination = Path(destination).absolute()
    resolved_dest = destination.resolve()
    if resolved_dest == objects or objects in resolved_dest.parents or resolved_dest == catalog or resolved_dest in catalog.parents:
        raise BackupError('Destination must not overlap the catalog or object directory')
    if not objects.is_dir() or not destination.parent.is_dir():
        raise BackupError('Object directory and backup parent must exist')
    try:
        destination.mkdir(mode=0o700)  # Fails if destination already exists; never overwrite.
        (destination / 'objects').mkdir(mode=0o700)
        with closing(_database(catalog)) as source, closing(sqlite3.connect(destination / 'catalog.sqlite')) as target:
            source.backup(target)
            rows = _inventory(target)
        os.chmod(destination / 'catalog.sqlite', 0o600)
        expected = {item[0] for item in rows}
        if {item.name for item in objects.iterdir()} != expected:
            raise BackupError('Object directory has missing or untracked files')
        for file_id, size, digest in rows:
            _copy_object(objects / file_id, destination / 'objects' / file_id, size, digest)
        manifest = {'format': 1, 'catalog_sha256': _digest(destination / 'catalog.sqlite'), 'file_count': len(rows)}
        fd = os.open(destination / 'manifest.json', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            json.dump(manifest, handle)
            handle.flush()
            os.fsync(handle.fileno())
        verify_snapshot(destination)
        return manifest
    except (OSError, sqlite3.Error, ValueError, TypeError) as exc:
        raise BackupError('Snapshot failed; inspect the incomplete destination without deleting source data') from exc


def verify_snapshot(snapshot_dir):
    root = Path(snapshot_dir)
    try:
        if root.is_symlink() or not root.is_dir():
            raise BackupError('Invalid backup directory')
        if {p.name for p in root.iterdir()} != {'catalog.sqlite', 'manifest.json', 'objects'}:
            raise BackupError('Snapshot is incomplete or contains unexpected files')
        for name in ('catalog.sqlite', 'manifest.json', 'objects'):
            if (root / name).is_symlink():
                raise BackupError('Snapshot contains a symlink')
        with (root / 'manifest.json').open(encoding='utf-8') as handle:
            manifest = json.load(handle)
        if not isinstance(manifest, dict) or manifest.get('format') != 1 or manifest.get('catalog_sha256') != _digest(root / 'catalog.sqlite'):
            raise BackupError('Catalog checksum does not match manifest')
        with closing(_database(root / 'catalog.sqlite')) as db:
            rows = _inventory(db)
        if manifest.get('file_count') != len(rows):
            raise BackupError('Snapshot file count does not match catalog')
        objects = root / 'objects'
        if not objects.is_dir() or {p.name for p in objects.iterdir()} != {row[0] for row in rows}:
            raise BackupError('Snapshot object list does not match catalog')
        for file_id, size, digest in rows:
            file = objects / file_id
            if file.is_symlink() or not file.is_file() or file.stat().st_size != size or _digest(file) != digest:
                raise BackupError('Snapshot object verification failed')
        return manifest
    except BackupError:
        raise
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError) as exc:
        raise BackupError('Snapshot verification failed') from exc


def main():
    parser = argparse.ArgumentParser(description='Create or verify an offline personal-cloud snapshot.')
    sub = parser.add_subparsers(dest='command', required=True)
    create = sub.add_parser('create')
    create.add_argument('--catalog', required=True)
    create.add_argument('--objects', required=True)
    create.add_argument('--destination', required=True)
    create.add_argument('--writers-stopped', action='store_true', help='Confirm all writers are stopped; not a technical lock')
    verify = sub.add_parser('verify')
    verify.add_argument('snapshot')
    args = parser.parse_args()
    try:
        if args.command == 'create':
            result = create_snapshot(args.catalog, args.objects, args.destination, writers_stopped=args.writers_stopped)
        else:
            result = verify_snapshot(args.snapshot)
        print(f"Snapshot verified: {result['file_count']} file(s).")
    except BackupError as exc:
        parser.exit(1, f'Backup error: {exc}\n')


if __name__ == '__main__':
    main()
