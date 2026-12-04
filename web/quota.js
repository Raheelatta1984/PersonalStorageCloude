// Client-side planning only. This must never be used as quota enforcement.
export function calculateQuota(limit, used, incoming) {
  for (const value of [limit, used, incoming]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('Enter non-negative whole numbers of bytes (up to 9,007,199,254,740,991).');
    }
  }
  const remaining = Math.max(0, limit - used);
  return { remaining, overLimit: used > limit, fits: used <= limit && incoming <= remaining };
}
