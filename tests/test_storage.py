import io
from pathlib import Path
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor

from personal_cloud.storage import (DuplicateFile, FileNotFound, FileStore,
                                    QuotaExceeded, SizeMismatch, UnknownOwner)

ALICE = '11111111-1111-4111-8111-111111111111'
BOB = '22222222-2222-4222-8222-222222222222'


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        objects = root / 'objects'
        objects.mkdir()
        self.store = FileStore(root / 'catalog.sqlite', objects)
        self.store.set_quota(ALICE, 10)
        self.store.set_quota(BOB, 10)

    def tearDown(self):
        self.tmp.cleanup()

    def test_store_and_retrieve_with_owner_isolation(self):
        entry = self.store.put(ALICE, 'photo.jpg', io.BytesIO(b'abc'), 3)
        self.assertEqual(self.store.list_files(BOB), [])
        with self.assertRaises(FileNotFound):
            self.store.open_file(BOB, entry.id)
        metadata, content = self.store.open_file(ALICE, entry.id)
        with content:
            self.assertEqual(content.read(), b'abc')
        self.assertEqual(metadata.name, 'photo.jpg')
        self.assertEqual(self.store.usage(ALICE), {'limit_bytes': 10, 'used_bytes': 3, 'reserved_bytes': 0})

    def test_duplicate_content_rejected_per_owner(self):
        self.store.put(ALICE, 'a', io.BytesIO(b'abc'), 3)
        with self.assertRaises(DuplicateFile):
            self.store.put(ALICE, 'b', io.BytesIO(b'abc'), 3)
        self.store.put(BOB, 'b', io.BytesIO(b'abc'), 3)
        self.assertEqual(len(self.store.list_files(ALICE)), 1)
        self.assertEqual(len(list(self.store.object_dir.iterdir())), 2)
        self.assertEqual(self.store.usage(ALICE)['reserved_bytes'], 0)

    def test_quota_and_reduction(self):
        self.store.put(ALICE, 'a', io.BytesIO(b'12345678'), 8)
        with self.assertRaises(QuotaExceeded):
            self.store.put(ALICE, 'b', io.BytesIO(b'123'), 3)
        self.store.set_quota(ALICE, 5)
        with self.assertRaises(QuotaExceeded):
            self.store.put(ALICE, 'b', io.BytesIO(b''), 0)
        self.store.set_quota(ALICE, 11)
        self.store.put(ALICE, 'b', io.BytesIO(b'123'), 3)

    def test_failed_or_invalid_uploads_release_reservation(self):
        for data, declared in [(b'a', 2), (b'abc', 2)]:
            with self.assertRaises(SizeMismatch):
                self.store.put(ALICE, 'a', io.BytesIO(data), declared)
        self.assertEqual(self.store.usage(ALICE)['reserved_bytes'], 0)
        self.assertEqual(list(self.store.object_dir.iterdir()), [])
        for name in ('../escape', 'a/b', 'a\\b', '', '.', 'line\nbreak'):
            with self.assertRaises(ValueError):
                self.store.put(ALICE, name, io.BytesIO(b''), 0)
        with self.assertRaises(UnknownOwner):
            self.store.put('33333333-3333-4333-8333-333333333333', 'a', io.BytesIO(b''), 0)

    def test_simultaneous_duplicate_writes_leave_only_one_object(self):
        barrier = threading.Barrier(2)
        class AlignedStream(io.BytesIO):
            def __init__(self, content):
                super().__init__(content)
                self.first = True
            def read(self, amount=-1):
                if self.first:
                    self.first = False
                    barrier.wait(timeout=5)
                return super().read(amount)
        def upload(name):
            try:
                return self.store.put(ALICE, name, AlignedStream(b'abc'), 3)
            except DuplicateFile:
                return None
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(upload, ['a', 'b']))
        self.assertEqual(sum(item is not None for item in results), 1)
        self.assertEqual(len(list(self.store.object_dir.iterdir())), 1)
        self.assertEqual(self.store.usage(ALICE)['reserved_bytes'], 0)

    def test_concurrent_reservations_cannot_overcommit(self):
        entered = threading.Event()
        release = threading.Event()
        class SlowStream(io.BytesIO):
            def read(self, amount=-1):
                if not entered.is_set():
                    entered.set()
                    if not release.wait(5):
                        raise TimeoutError('test timed out')
                return super().read(amount)
        with ThreadPoolExecutor(max_workers=1) as executor:
            pending = executor.submit(self.store.put, ALICE, 'first', SlowStream(b'123456'), 6)
            try:
                self.assertTrue(entered.wait(5))
                self.assertEqual(self.store.usage(ALICE)['reserved_bytes'], 6)
                with self.assertRaises(QuotaExceeded):
                    self.store.put(ALICE, 'second', io.BytesIO(b'abcdef'), 6)
            finally:
                release.set()
            pending.result(timeout=5)
        self.assertEqual(self.store.usage(ALICE)['used_bytes'], 6)


if __name__ == '__main__':
    unittest.main()
