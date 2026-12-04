"""Quota calculations for the personal storage requirement REQ-006.

These functions do not enforce quotas or reserve space. A storage service must
perform its own atomic, authenticated checks before accepting a file.
"""

from dataclasses import dataclass


def _non_negative_integer(value: int, name: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer number of bytes")


@dataclass(frozen=True)
class QuotaStatus:
    """A snapshot, not a reservation of capacity."""

    limit_bytes: int
    used_bytes: int
    remaining_bytes: int
    over_limit: bool


def quota_status(limit_bytes: int, used_bytes: int) -> QuotaStatus:
    """Return remaining capacity, including after a limit has been reduced."""
    _non_negative_integer(limit_bytes, "limit_bytes")
    _non_negative_integer(used_bytes, "used_bytes")
    return QuotaStatus(
        limit_bytes=limit_bytes,
        used_bytes=used_bytes,
        remaining_bytes=max(0, limit_bytes - used_bytes),
        over_limit=used_bytes > limit_bytes,
    )


def fits_quota(limit_bytes: int, used_bytes: int, incoming_bytes: int) -> bool:
    """Check whether a single proposed upload fits the provided snapshot.

    At exactly the limit the upload fits. If a limit is reduced below current
    usage, no upload fits, including a zero-byte upload. This is only a
    calculation; concurrent uploads require transactional enforcement.
    """
    status = quota_status(limit_bytes, used_bytes)
    _non_negative_integer(incoming_bytes, "incoming_bytes")
    return not status.over_limit and incoming_bytes <= status.remaining_bytes
