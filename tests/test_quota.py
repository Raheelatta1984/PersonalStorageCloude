"""Unit checks for REQ-006 storage allocations (not end-to-end acceptance tests)."""
import unittest

from personal_cloud.quota import fits_quota, quota_status


class QuotaTests(unittest.TestCase):
    def test_remaining_capacity(self):
        status = quota_status(limit_bytes=2000, used_bytes=750)
        self.assertEqual(status.remaining_bytes, 1250)
        self.assertFalse(status.over_limit)

    def test_upload_can_fill_but_not_exceed_allocation(self):
        self.assertTrue(fits_quota(2000, 750, 1250))
        self.assertFalse(fits_quota(2000, 750, 1251))

    def test_usage_at_limit(self):
        self.assertTrue(fits_quota(2000, 2000, 0))
        self.assertFalse(fits_quota(2000, 2000, 1))

    def test_reduced_limit_below_usage(self):
        status = quota_status(1000, 1200)
        self.assertEqual(status.remaining_bytes, 0)
        self.assertTrue(status.over_limit)
        self.assertFalse(fits_quota(1000, 1200, 0))
        self.assertFalse(fits_quota(1000, 1200, 1))

    def test_increasing_limit_enables_upload(self):
        self.assertFalse(fits_quota(1000, 1000, 1))
        self.assertTrue(fits_quota(1001, 1000, 1))

    def test_zero_limit(self):
        self.assertTrue(fits_quota(0, 0, 0))
        self.assertFalse(fits_quota(0, 0, 1))

    def test_rejects_invalid_byte_counts(self):
        for invalid in (-1, 1.5, "1", None, True):
            with self.subTest(value=invalid):
                for args in ((invalid, 0, 0), (0, invalid, 0), (0, 0, invalid)):
                    with self.assertRaises(ValueError):
                        fits_quota(*args)


if __name__ == "__main__":
    unittest.main()
