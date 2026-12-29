import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPrivateSubnet,
  hostsForSubnet,
  isAllowedOrigin,
  parseAuthSid,
  redactSid,
  probeHost,
  scanSubnet,
  loginNas,
  fetchHealth,
} from '../companion/lib.mjs';

test('only private /24 prefixes are accepted for scanning', () => {
  assert.equal(isPrivateSubnet('192.168.1'), true);
  assert.equal(isPrivateSubnet('10.0.0'), true);
  assert.equal(isPrivateSubnet('172.20.5'), true);
  assert.equal(isPrivateSubnet('8.8.8'), false);
  assert.equal(isPrivateSubnet('192.168.1.5'), false);
  assert.equal(isPrivateSubnet('192.168.999'), false);
  assert.equal(isPrivateSubnet('172.40.1'), false);
  assert.throws(() => hostsForSubnet('1.1.1'));
});

test('a /24 scan covers .1 to .254 only', () => {
  const hosts = hostsForSubnet('192.168.1');
  assert.equal(hosts.length, 254);
  assert.equal(hosts[0], '192.168.1.1');
  assert.equal(hosts[253], '192.168.1.254');
});

test('origins must match an allowed entry exactly or by pattern', () => {
  const allowed = ['http://localhost:5173', /^https:\/\/[a-z0-9-]+\.vercel\.app$/i];
  assert.equal(isAllowedOrigin('http://localhost:5173', allowed), true);
  assert.equal(isAllowedOrigin('https://my-app.vercel.app', allowed), true);
  assert.equal(isAllowedOrigin('https://evil.example.com', allowed), false);
  assert.equal(isAllowedOrigin(undefined, allowed), false);
});

test('parses the session id from a successful QTS login response', () => {
  const xml = '<QDocRoot version="1.0"><authPassed><![CDATA[1]]></authPassed><authSid><![CDATA[ral08opo]]></authSid></QDocRoot>';
  assert.deepEqual(parseAuthSid(xml), { ok: true, sid: 'ral08opo' });
});

test('rejects a failed login and an empty response', () => {
  assert.equal(parseAuthSid('<authPassed><![CDATA[0]]></authPassed>').ok, false);
  assert.equal(parseAuthSid('').ok, false);
});

test('redacts the session id from output', () => {
  assert.equal(redactSid('sid=ral08opo&x', 'ral08opo'), 'sid=[SID]&x');
});

test('probe recognises a QTS web page and ignores others', async () => {
  const qnap = async () => new Response('<title>QNAP Turbo NAS</title>');
  const other = async () => new Response('<title>Router</title>');
  const down = async () => { throw new Error('refused'); };
  assert.equal((await probeHost('192.168.1.50', 8080, { fetchImpl: qnap })).found, true);
  assert.equal((await probeHost('192.168.1.1', 8080, { fetchImpl: other })).found, false);
  assert.equal((await probeHost('192.168.1.2', 8080, { fetchImpl: down })).found, false);
});

test('subnet scan reports only QNAP hosts, sorted', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('.50:')) return new Response('QTS');
    if (url.includes('.7:')) return new Response('QNAP');
    return new Response('nothing');
  };
  const found = await scanSubnet('192.168.1', { fetchImpl });
  assert.deepEqual(found, [{ host: '192.168.1.7', port: 8080 }, { host: '192.168.1.50', port: 8080 }]);
});

test('login sends the password base64-encoded and returns the sid', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: init.body.toString() };
    return new Response('<authPassed><![CDATA[1]]></authPassed><authSid><![CDATA[abc123]]></authSid>');
  };
  const result = await loginNas({ base: 'http://192.168.1.50:8080', user: 'admin', password: 'admin', fetchImpl });
  assert.equal(result.sid, 'abc123');
  assert.equal(sent.url, 'http://192.168.1.50:8080/cgi-bin/authLogin.cgi');
  assert.equal(sent.body, 'user=admin&pwd=YWRtaW4%3D');
});

test('health output never contains the session id', async () => {
  const fetchImpl = async (url) => new Response(`ok for ${url}`);
  const health = await fetchHealth({ base: 'http://192.168.1.50:8080', sid: 'SECRET1', fetchImpl });
  assert.equal(health.system.includes('SECRET1'), false);
  assert.equal(health.disks.includes('SECRET1'), false);
});
