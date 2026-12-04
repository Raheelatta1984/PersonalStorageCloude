# Personal Storage Cloud

A work-in-progress foundation for a personal and family cloud, informed by the
ENG-5E69ACB2 revision 77 requirements. The intended first capability is private,
per-person storage on a NAS with administrator-managed allocations (REQ-006).
The identified device is a QNAP TS-431X. The NAS firmware, interface, Raspberry
Pi details, network topology, and deployment architecture are not yet confirmed.

## Current status

The browser prototype includes Supabase email/password **sign-in and sign-out**
for existing accounts, when explicitly configured, and a local quota planner.
A Python API connects the browser to a file store, verifies Supabase sessions,
and provides per-owner quota reservations and duplicate checks. It has been
tested with a simulated identity provider and temporary files, **not** with a
live Supabase project or the QNAP NAS. Sign-in alone does not establish family
sharing rules. It also includes quota requests, administrator allocation controls,
read-only storage checks, and an offline snapshot utility. Account creation,
NAS monitoring, automated recovery and the AI agent are not implemented. It is **not ready for real personal
data or production use**. Unit checks are not a substitute for end-to-end
acceptance and security testing.

The planner only performs a calculation. The storage core reserves quota in a
SQLite transaction, but callers must authenticate and authorize every operation.
The API is not deployed. Invitation flows, sharing, automated recovery,
real-provider integration and end-to-end security verification still need work.

## Local setup

Requires Node.js 20.19+ or 22.12+ and npm (for Vite), plus Python 3.11+ for the
API and Python tests.

```sh
npm ci
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env.local
npm run dev
```

Open the local URL printed by Vite. Without Supabase configuration the app
still runs, but sign-in is disabled. The Arena live preview needs its own
server-side access to Supabase for token verification; a browser being able to
reach Supabase does not prove the preview API can. For sign-in testing with **non-sensitive
test accounts**:

1. In a Supabase project you control, enable email/password authentication and
   provision a test account through the Supabase dashboard. This app does not
   create accounts or modify the project for you.
2. Set `VITE_SUPABASE_URL` to that project's HTTPS URL and
   `VITE_SUPABASE_PUBLISHABLE_KEY` to its publishable key (or legacy anon key)
   in `.env.local`, then restart Vite. These values are included in browser
   bundles. **Never use a secret, service-role key, database password or user
   password here.** The configuration rejects secret/service-role keys, but
   review what you put in browser-facing environment variables.
3. Sign in using the test account. Sessions are held in browser memory, not
   persisted across reloads; sign-out targets the current session only. This
   prototype does not provide invitations, MFA setup, password recovery, or
   complete production-grade authorization and protection for data resources.

Do not commit `.env.local`. Never include real user information in test data.
Supabase's configuration, security policies, network access, provider terms and
costs need review before production. No database changes have been applied by
this project.

## Tests and build

```sh
npm test
PYTHONPATH=src .venv/bin/python -m unittest discover -s tests -v
npm run build
```

The planner's integer-byte limit is JavaScript's maximum safe integer
(9,007,199,254,740,991 bytes). Zero-byte and over-limit behavior are prototype
choices, not confirmed product rules. The Python quota module is also only a
calculation and does not enforce storage limits.

## Test the file service locally

Use only disposable test files. First create a dedicated test Supabase project,
configure its email/password provider, and provision a test user. Use the same
project URL and publishable (or legacy anon) key for both frontend and API.
Never use a service-role key. Set `VITE_SUPABASE_URL` and
`VITE_SUPABASE_PUBLISHABLE_KEY` in `.env.local` and restart Vite.

In a separate terminal at the repository root, with the virtual environment
installed as above:

```sh
mkdir -p .local-data/objects .local-data/scratch
export STORAGE_OBJECT_DIR="$PWD/.local-data/objects"
export STORAGE_SCRATCH_DIR="$PWD/.local-data/scratch"
export STORAGE_CATALOG_PATH="$PWD/.local-data/catalog.sqlite"
export SUPABASE_URL="https://YOUR-TEST-PROJECT.supabase.co"
export SUPABASE_PUBLISHABLE_KEY="YOUR-PUBLISHABLE-KEY"
# Optional: trusted administrator user UUIDs, separated by commas.
export STORAGE_ADMIN_IDS="YOUR-ADMIN-USER-UUID"
# Use the canonical UUID of your test user and an allocation in bytes:
PYTHONPATH=src .venv/bin/python -m personal_cloud.manage YOUR-TEST-USER-UUID 2000000000
PYTHONPATH=src .venv/bin/uvicorn personal_cloud.api:create_configured_app --factory --host 127.0.0.1 --port 8000
```

Open the Vite app, sign in and use **My files**. The browser calls same-origin
`/api` URLs; Vite forwards them to the local service. The API validates every
request against Supabase Auth and derives the storage owner from the verified
user. Users must first exist in Supabase. An administrator can provision
allocations in the app, or locally with the CLI; there is no invitation flow.
The administrator UUID allowlist is server-controlled and defaults to empty.
Only allowlist trusted Supabase users. Restart the API after changing it. The
CLI quota operation is not recorded in the API audit events. The API stages uploads in scratch storage, with a default
100 MiB per-file limit and two simultaneous uploads; set
`STORAGE_MAX_UPLOAD_BYTES` to change the limit. The limit is not a capacity or
performance recommendation. Restart the API after changing its environment.

Vite's proxy is a development convenience, not a production deployment. A real
deployment needs an appropriately secured same-origin reverse proxy, TLS, rate
limits, bounded request duration, access controls, logging, security testing,
monitoring, backups, and recovery. Do not expose the API or NAS management
interface directly to the public internet. Uploads, listings and downloads
have been exercised in API tests with mocked identity, not against a real NAS
or Supabase project.

## Offline test snapshots

A manual snapshot utility is available for disposable test data. **Stop all API
and other writers first.** The `--writers-stopped` flag is your confirmation;
it does not detect or prevent another process writing. Point the destination at
a new directory on an independent backup volume. It must not already exist.

```sh
PYTHONPATH=src .venv/bin/python -m personal_cloud.backup create \
  --catalog "$STORAGE_CATALOG_PATH" --objects "$STORAGE_OBJECT_DIR" \
  --destination /path/to/new-test-snapshot --writers-stopped
PYTHONPATH=src .venv/bin/python -m personal_cloud.backup verify /path/to/new-test-snapshot
```

The utility copies the catalog and tracked objects, checks digests, and refuses
pending or untracked objects. Failed attempts can leave an incomplete destination;
never delete the source to clear it. Snapshot files are **not encrypted** and
checksums do not authenticate them against deliberate tampering. There is no
scheduler, retention policy, automated restore, or live-device recovery test.
A unit test restores disposable data to a separate empty directory; this does not
establish a production recovery procedure. Test backup encryption, independent
storage, and actual restore before trusting it with real data.

## Family administration and health

Members can request a total byte allocation; allowlisted administrators can
approve it, or set a user's allocation directly. Admin API changes are recorded
in a local SQLite event table, which is not tamper-proof or a complete audit log.
The local health view checks the application catalog and filesystem capacity on
demand; it does not verify NAS disk health, mount identity, backups, or security.
It has no continuous monitoring or alerts and takes no automatic repair action.

## Storage core and QNAP preparation

`src/personal_cloud/storage.py` provides single-node storage operations for a
pre-existing object directory and a separate SQLite catalog. The core accepts
an owner UUID from its caller: **that value is not authenticated by the core**.
The API verifies the identity before calling it; do not expose the core directly
to untrusted callers. See [storage notes](docs/storage.md)
for assumptions, recovery limitations, and safe QNAP preparation. Do not use
this code with real files until those limitations have been addressed and tested.

The selected direction is NAS file storage and a separate Supabase project for
identity. Neither has been configured or modified by this repository.

## Decisions needed before integration

- Confirm the QNAP firmware/version, available secure interfaces and storage
  configuration, and the Raspberry Pi model and operating system.
- Confirm where metadata will live and how mobile users will reach the NAS
  securely. Do not expose NAS management
  interfaces directly to the internet as a shortcut.
- Define profile invitation and admin privileges, quota units and reservation
  behavior, duplicate handling, recovery objectives, and backup/restore plans.
- Validate the technical and security reservations in the handoff, obtain an
  independent security review, and implement and run acceptance tests before
  using real data or releasing the system.

## License

GPL-3.0; see [LICENSE](LICENSE).

## Vercel frontend deployment

`vercel.json` builds the Vite frontend into `dist` when the project root is the
repository root. A Vercel deployment from an earlier commit will not include
uncommitted changes in this workspace. For a deployment with sign-in, configure
`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` as Vercel environment
variables before building; use only the URL and publishable/anon key, never a
secret or service-role key. Without them the page opens with sign-in disabled.

This configuration deploys **only the frontend**. The Python storage API, its
SQLite catalog and the NAS are not hosted or connected by Vercel. The Vite
`/api` development proxy is not present in a Vercel build; a securely hosted
backend and same-origin routing are needed before file features will work.
Do not use the application for real data until the security, backup, recovery
and device reviews are complete.
