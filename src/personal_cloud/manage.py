"""Local administrative CLI. Run only on a trusted machine."""
import argparse
import os
from .storage import FileStore


def main():
    parser = argparse.ArgumentParser(description='Provision a storage quota for a Supabase user UUID.')
    parser.add_argument('owner_uuid', help='Canonical UUID from the Supabase user record')
    parser.add_argument('limit_bytes', type=int, help='Storage allocation in bytes')
    args = parser.parse_args()
    store = FileStore(os.environ['STORAGE_CATALOG_PATH'], os.environ['STORAGE_OBJECT_DIR'])
    store.set_quota(args.owner_uuid, args.limit_bytes)
    print('Quota configured.')


if __name__ == '__main__':
    main()
