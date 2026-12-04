import io
from pathlib import Path
import sqlite3
import shutil
import tempfile
import unittest

from personal_cloud.backup import BackupError, create_snapshot, verify_snapshot
from personal_cloud.storage import FileStore

OWNER = '11111111-1111-4111-8111-111111111111'


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.objects = self.root / 'objects'
        self.objects.mkdir()
        self.catalog = self.root / 'catalog.sqlite'
        self.store = FileStore(self.catalog, self.objects)
        self.store.set_quota(OWNER, 100)
        self.entry = self.store.put(OWNER, 'example.txt', io.BytesIO(b'test data'), 9)
        self.destination = self.root / 'snapshot'

    def tearDown(self):
        self.temp.cleanup()

    def test_offline_snapshot_and_verification(self):
        snapshot = create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)
        self.assertEqual(snapshot['file_count'], 1)
        self.assertEqual(verify_snapshot(self.destination), snapshot)
        self.assertEqual((self.destination / 'objects' / self.entry.id).read_bytes(), b'test data')
        with self.assertRaises(BackupError):
            create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)
        self.assertEqual((self.objects / self.entry.id).read_bytes(), b'test data')

    def test_refuses_without_operator_confirmation_or_inside_objects(self):
        with self.assertRaises(BackupError):
            create_snapshot(self.catalog, self.objects, self.destination)
        with self.assertRaises(BackupError):
            create_snapshot(self.catalog, self.objects, self.objects / 'backup', writers_stopped=True)
        self.assertFalse(self.destination.exists())

    def test_restore_to_separate_empty_directory_with_test_data(self):
        create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)
        verify_snapshot(self.destination)
        restore = self.root / 'restore'
        restore.mkdir()
        shutil.copy2(self.destination / 'catalog.sqlite', restore / 'catalog.sqlite')
        shutil.copytree(self.destination / 'objects', restore / 'objects')
        restored = FileStore(restore / 'catalog.sqlite', restore / 'objects')
        metadata, content = restored.open_file(OWNER, self.entry.id)
        with content:
            self.assertEqual(content.read(), b'test data')
        self.assertEqual(metadata.name, 'example.txt')
        self.assertEqual(restored.usage(OWNER)['used_bytes'], 9)

    def test_tampered_snapshot_fails_verification(self):
        create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)
        (self.destination / 'objects' / self.entry.id).write_bytes(b'bad bytes')
        with self.assertRaises(BackupError): verify_snapshot(self.destination)

    def test_refuses_pending_or_untracked_objects(self):
        (self.objects / 'unexpected.pending').write_bytes(b'x')
        with self.assertRaises(BackupError):
            create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)
        self.assertEqual((self.objects / self.entry.id).read_bytes(), b'test data')

    def test_refuses_pending_catalog_entry(self):
        with sqlite3.connect(self.catalog) as db:
            db.execute("INSERT INTO files(id, owner_id, name, size, state) VALUES (?, ?, 'pending', 1, 'pending')", ('33333333-3333-4333-8333-333333333333', OWNER))
        with self.assertRaises(BackupError):
            create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)

    def test_refuses_symlinked_object(self):
        source = self.objects / self.entry.id
        source.unlink()
        target = self.root / 'alternate'
        target.write_bytes(b'test data')
        source.symlink_to(target)
        with self.assertRaises(BackupError):
            create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)
        self.assertEqual(target.read_bytes(), b'test data')

    def test_refuses_corrupt_or_symlinked_object(self):
        (self.objects / self.entry.id).write_bytes(b'bad bytes')
        with self.assertRaises(BackupError):
            create_snapshot(self.catalog, self.objects, self.destination, writers_stopped=True)
