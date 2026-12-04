import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthService, isPublicKey, validateAuthConfig } from '../web/auth.js';

const anonKey = `eyJ.test.${'sig'}`;
const jwt = role => `header.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.signature`;

test('unconfigured or incomplete settings do not construct a client', () => {
  let called = false;
  const factory = () => { called = true; };
  assert.equal(createAuthService('', '', factory).client, null);
  assert.equal(createAuthService('https://example.supabase.co', '', factory).client, null);
  assert.equal(called, false);
});

test('only publishable and legacy anon keys are accepted', () => {
  assert.equal(isPublicKey('sb_publishable_test123'), true);
  assert.equal(isPublicKey(jwt('anon')), true);
  assert.equal(isPublicKey(jwt('service_role')), false);
  assert.equal(isPublicKey('sb_secret_notallowed'), false);
  assert.equal(isPublicKey(anonKey), false);
});

test('project URL must be an HTTPS origin without embedded credentials or query', () => {
  for (const url of ['http://example.com', 'https://name:pass@example.com', 'https://example.com/path', 'https://example.com?x=1', 'not-a-url']) {
    assert.equal(validateAuthConfig(url, 'sb_publishable_test123').configured, false);
  }
  assert.equal(validateAuthConfig('https://example.supabase.co', 'sb_publishable_test123').configured, true);
});

test('configured client uses memory-only sessions and does not process redirect tokens', () => {
  let captured;
  const stub = {};
  const service = createAuthService('https://example.supabase.co', 'sb_publishable_test123', (...args) => { captured = args; return stub; });
  assert.equal(service.client, stub);
  assert.deepEqual(captured[2].auth, { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false });
});

test('sign-in forwards credentials and propagates the provider response', async () => {
  const { signInWithPassword } = await import('../web/auth.js');
  let received;
  const response = { data: { session: null }, error: { message: 'invalid' } };
  const client = { auth: { signInWithPassword: async credentials => { received = credentials; return response; } } };
  assert.equal(await signInWithPassword(client, 'test@example.invalid', 'test-password'), response);
  assert.deepEqual(received, { email: 'test@example.invalid', password: 'test-password' });
});

test('sign-out targets only the current session and propagates errors', async () => {
  const { signOutCurrentSession } = await import('../web/auth.js');
  let options;
  const response = { error: { message: 'network failure' } };
  const client = { auth: { signOut: async value => { options = value; return response; } } };
  assert.equal(await signOutCurrentSession(client), response);
  assert.deepEqual(options, { scope: 'local' });
});
