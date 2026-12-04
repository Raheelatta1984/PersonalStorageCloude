# Storage core and QNAP preparation

## What is implemented

`personal_cloud.storage.FileStore` is a local Python library. The initial
HTTP adapter verifies Supabase sessions and exposes upload, list and download
operations; an administrator provisions quotas via a local CLI. This is **not
a complete or production-ready service**. The core reserves bytes under a SQLite write transaction and
checks a SHA-256 digest for duplicates **within the same owner**. File names
are metadata; random IDs are used for on-disk paths. The unit tests cover
owner-scoped lookups, quota contention and failures using temporary files.

The caller must authenticate identity and authorize every operation, especially
`set_quota`. The owner UUID argument is not proof of identity. No invitation,
sharing, deletion, tamper-proof audit trail, malware scanning, TLS termination,
NAS integration, or remote access is implemented. Admin allocation changes
made via the API are recorded locally; CLI quota changes are not. No production security,
recovery, durability, performance, or real-NAS testing has been performed.

## Storage assumptions and recovery blockers

- A single service instance should own a dedicated object directory. The
  directory must already exist and be writable only by the service account.
  Do not point it at a directory containing existing family files.
- Put the SQLite catalog on reliable **local** storage, not an SMB/NFS mount.
  The object directory can be a mount only after its behavior has been tested.
  Temporary and final files must share a filesystem that supports hard links,
  exclusive creation and file synchronization. The QNAP setup has not been
  tested against these assumptions.
- A process crash between filesystem and database operations can leave pending
  reservations or orphan files. No automated reconciliation, retention policy,
  or production restore workflow exists. Do not delete or reuse the catalog or object
  directory to clear this state: doing so may destroy data. An offline snapshot utility exists for disposable tests, but it does not
  lock out writers. Recovery tooling, filesystem durability guarantees,
  continuous monitoring, encryption, and real-device restore testing remain
  release blockers. Lowering a quota while uploads are already reserved does not cancel
  those in-progress uploads.
- `put` reads one extra byte to verify the stream size. A future HTTP handler
  must pass a stream bounded to the request body, set deadlines and size limits,
  handle disconnects and not allow it to consume a subsequent request.
- Deduplication relies on SHA-256 and is scoped per owner. A duplicate may be
  rejected for quota first if there is insufficient room for its reservation.
  Cross-user sharing/deduplication and their privacy implications are undecided.

## Prepare the QNAP safely

1. Find the **QTS firmware version**, disk health and existing storage setup in
   the local QNAP administration interface. Do not initialize, format, reset,
   or rebuild disks until the existing contents are understood and backed up.
2. Check the exact TS-431X firmware support and update guidance with QNAP;
   confirm the intended storage volume and a dedicated share/service account.
   Avoid using the NAS administrator account for the application.
3. Keep management interfaces off the public internet; disable unnecessary
   services and automatic port forwarding. Agree a secure remote-access design
   before enabling access from phones away from home.
4. Identify the Raspberry Pi model/OS (if it will host the service), and choose
   where the local catalog and NAS mount will live. Test mounting, permissions,
   hard-link support and behavior during network loss using disposable data.
5. Establish independent backups and rehearse a restore. RAID is not a backup.
   Agree recovery objectives and obtain a security review before family use.

No configuration steps have been executed on your NAS, and this checklist is
not a substitute for the device's current documentation or a security review.
