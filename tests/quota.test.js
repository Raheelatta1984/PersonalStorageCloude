import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateQuota } from '../web/quota.js';

test('REQ-006: a file can fill but not exceed a proposed allocation', () => {
  assert.deepEqual(calculateQuota(2000, 750, 1250), { remaining: 1250, overLimit: false, fits: true });
  assert.equal(calculateQuota(2000, 750, 1251).fits, false);
});

test('reduced limits and zero-byte files match the quota prototype', () => {
  assert.deepEqual(calculateQuota(1000, 1200, 0), { remaining: 0, overLimit: true, fits: false });
  assert.equal(calculateQuota(0, 0, 0).fits, true);
});

test('rejects invalid and unsafe byte counts', () => {
  for (const invalid of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1']) {
    assert.throws(() => calculateQuota(invalid, 0, 0));
    assert.throws(() => calculateQuota(0, invalid, 0));
    assert.throws(() => calculateQuota(0, 0, invalid));
  }
});
