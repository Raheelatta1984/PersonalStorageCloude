import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient
from personal_cloud.api import SupabaseVerifier, create_app
from personal_cloud.storage import FileStore

ALICE = '11111111-1111-4111-8111-111111111111'
BOB = '22222222-2222-4222-8222-222222222222'


async def verifier(token):
    if token == 'alice': return ALICE
    if token == 'bob': return BOB
    if token == 'offline': raise HTTPException(503, 'Identity service unavailable')
    raise HTTPException(401, 'Invalid session')


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        objects = root / 'objects'
        objects.mkdir()
        store = FileStore(root / 'catalog.sqlite', objects)
        store.set_quota(ALICE, 10)
        store.set_quota(BOB, 10)
        self.client = TestClient(create_app(store, verifier, root, max_upload_bytes=10))
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.temp.cleanup()

    def headers(self, token='alice', name='test.txt'):
        return {'Authorization': 'Bearer ' + token, 'X-File-Name': name}

    def test_auth_required_and_outage_fails_closed(self):
        self.assertEqual(self.client.get('/api/files').status_code, 401)
        self.assertEqual(self.client.get('/api/files', headers=self.headers('invalid')).status_code, 401)
        self.assertEqual(self.client.get('/api/files', headers=self.headers('offline')).status_code, 503)

    def test_upload_list_download_and_isolation(self):
        upload = self.client.post('/api/files', headers=self.headers(), content=b'hello')
        self.assertEqual(upload.status_code, 201)
        file_id = upload.json()['id']
        own = self.client.get('/api/files', headers=self.headers()).json()['files']
        self.assertEqual(len(own), 1)
        self.assertEqual(self.client.get('/api/files', headers=self.headers('bob')).json()['files'], [])
        self.assertEqual(self.client.get('/api/files/' + file_id, headers=self.headers('bob')).status_code, 404)
        download = self.client.get('/api/files/' + file_id, headers=self.headers())
        self.assertEqual(download.content, b'hello')
        self.assertEqual(download.headers['cache-control'], 'no-store')
        self.assertIn('attachment', download.headers['content-disposition'])
        self.assertEqual(self.client.get('/api/usage', headers=self.headers()).json()['used_bytes'], 5)

    def test_quota_duplicate_size_and_filename_errors(self):
        self.assertEqual(self.client.post('/api/files', headers=self.headers(), content=b'hello').status_code, 201)
        self.assertEqual(self.client.post('/api/files', headers=self.headers(), content=b'hello').status_code, 409)
        self.assertEqual(self.client.post('/api/files', headers=self.headers(), content=b'123456').status_code, 409)
        self.assertEqual(self.client.post('/api/files', headers=self.headers(), content=b'01234567890').status_code, 413)
        self.assertEqual(self.client.post('/api/files', headers=self.headers(name='%2E%2E%2Fa'), content=b'a').status_code, 400)
        self.assertEqual(self.client.get('/api/files/not-an-id', headers=self.headers()).status_code, 404)

    def test_unprovisioned_user_denied(self):
        async def unprovisioned(_): return '33333333-3333-4333-8333-333333333333'
        root = Path(self.temp.name)
        store = FileStore(root / 'catalog.sqlite', root / 'objects')
        with TestClient(create_app(store, unprovisioned, root)) as client:
            self.assertEqual(client.get('/api/files', headers=self.headers()).status_code, 403)

    def test_verifier_rejects_insecure_configuration(self):
        with self.assertRaises(ValueError): SupabaseVerifier('http://example.org', 'sb_publishable_123')
        with self.assertRaises(ValueError): SupabaseVerifier('https://example.org', 'sb_secret_123')

class VerifierTests(unittest.IsolatedAsyncioTestCase):
    async def test_verifies_token_with_supabase_and_uses_returned_id(self):
        from unittest.mock import patch
        import httpx
        calls = []
        real_client = httpx.AsyncClient
        def handle(request):
            calls.append(request)
            return httpx.Response(200, json={'id': ALICE})
        def factory(**kwargs):
            return real_client(transport=httpx.MockTransport(handle), **kwargs)
        with patch('personal_cloud.api.httpx.AsyncClient', side_effect=factory):
            result = await SupabaseVerifier('https://example.supabase.co', 'sb_publishable_example')('token')
        self.assertEqual(result, ALICE)
        self.assertEqual(str(calls[0].url), 'https://example.supabase.co/auth/v1/user')
        self.assertEqual(calls[0].headers['authorization'], 'Bearer token')
        self.assertEqual(calls[0].headers['apikey'], 'sb_publishable_example')

    async def test_verifier_rejects_invalid_or_unavailable_provider(self):
        from unittest.mock import patch
        import httpx
        real_client = httpx.AsyncClient
        for status, expected in [(401, 401), (500, 503)]:
            def factory(**kwargs):
                return real_client(transport=httpx.MockTransport(lambda request: httpx.Response(status)), **kwargs)
            with patch('personal_cloud.api.httpx.AsyncClient', side_effect=factory):
                with self.assertRaises(HTTPException) as error:
                    await SupabaseVerifier('https://example.supabase.co', 'sb_publishable_example')('token')
            self.assertEqual(error.exception.status_code, expected)

class AdministrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        (root / 'objects').mkdir()
        self.store = FileStore(root / 'catalog.sqlite', root / 'objects')
        self.store.set_quota(BOB, 10)
        self.client = TestClient(create_app(self.store, verifier, root, admin_ids=[ALICE]))
        self.client.__enter__()
        self.admin = {'Authorization': 'Bearer alice'}
        self.member = {'Authorization': 'Bearer bob'}

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.temp.cleanup()

    def test_non_admin_cannot_inspect_or_modify_other_users(self):
        self.assertEqual(self.client.get('/api/admin/owners', headers=self.member).status_code, 403)
        self.assertEqual(self.client.put(f'/api/admin/owners/{BOB}/quota', headers=self.member, json={'limit_bytes': 100}).status_code, 403)
        self.assertEqual(self.client.get('/api/admin/events', headers=self.member).status_code, 403)
        self.assertEqual(self.store.usage(BOB)['limit_bytes'], 10)

    def test_member_requests_change_admin_approves_and_audits(self):
        response = self.client.post('/api/quota-requests', headers=self.member, json={'limit_bytes': 50})
        self.assertEqual(response.status_code, 201)
        request_id = response.json()['id']
        self.assertEqual(self.client.get('/api/quota-requests', headers=self.member).json()['requests'][0]['state'], 'pending')
        self.assertEqual(self.client.post(f'/api/admin/quota-requests/{request_id}/approve', headers=self.member).status_code, 403)
        self.assertEqual(self.client.post(f'/api/admin/quota-requests/{request_id}/approve', headers=self.admin).status_code, 200)
        self.assertEqual(self.store.usage(BOB)['limit_bytes'], 50)
        self.assertEqual(self.client.post(f'/api/admin/quota-requests/{request_id}/approve', headers=self.admin).status_code, 404)
        event = self.client.get('/api/admin/events', headers=self.admin).json()['events'][0]
        self.assertEqual((event['actor_id'], event['target_id'], event['value_bytes']), (ALICE, BOB, 50))
        self.assertEqual(self.client.get('/api/quota-requests', headers=self.member).json()['requests'][0]['state'], 'approved')

    def test_admin_can_provision_and_input_is_strict(self):
        self.assertEqual(self.client.put(f'/api/admin/owners/{ALICE}/quota', headers=self.admin, json={'limit_bytes': 20}).status_code, 200)
        self.assertEqual(self.store.usage(ALICE)['limit_bytes'], 20)
        self.assertEqual(self.client.put('/api/admin/owners/not-a-uuid/quota', headers=self.admin, json={'limit_bytes': 1}).status_code, 400)
        for invalid in [-1, 1.5, True, '1', 2**63]:
            self.assertEqual(self.client.post('/api/quota-requests', headers=self.member, json={'limit_bytes': invalid}).status_code, 422)

    def test_health_is_admin_only_and_does_not_claim_nas_health(self):
        self.assertEqual(self.client.get('/api/admin/health', headers=self.member).status_code, 403)
        health = self.client.get('/api/admin/health', headers=self.admin).json()
        self.assertTrue(health['catalog_ok'])
        self.assertFalse(health['nas_health_verified'])
        self.assertTrue(health['object_filesystem']['available'])
        self.assertEqual(health['pending_uploads'], 0)

    def test_no_admins_by_default(self):
        root = Path(self.temp.name)
        with TestClient(create_app(self.store, verifier, root)) as client:
            self.assertEqual(client.get('/api/admin/owners', headers=self.admin).status_code, 403)
