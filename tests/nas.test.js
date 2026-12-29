import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHost, normalizePort, buildNasUrl, probeNas, assessLeds, redactLog } from '../web/nas.js';

test('accepts an IPv4 address or host name and rejects URLs or credentials', () => {
  assert.deepEqual(normalizeHost(' 192.168.1.50 '), { ok: true, value: '192.168.1.50' });
  assert.deepEqual(normalizeHost('NAS.local'), { ok: true, value: 'nas.local' });
  assert.equal(normalizeHost('http://192.168.1.50').ok, false);
  assert.equal(normalizeHost('user:pass@nas').ok, false);
  assert.equal(normalizeHost('192.168.1.300').ok, false);
  assert.equal(normalizeHost('').ok, false);
});

test('validates ports and builds URLs with scheme defaults', () => {
  assert.equal(normalizePort('', 'http').value, 8080);
  assert.equal(normalizePort('0', 'http').ok, false);
  assert.equal(normalizePort('70000', 'http').ok, false);
  assert.equal(buildNasUrl({ scheme: 'http', host: '192.168.1.50', port: '' }), 'http://192.168.1.50:8080/');
  assert.equal(buildNasUrl({ scheme: 'https', host: 'nas.local', port: '443' }), 'https://nas.local/');
  assert.equal(buildNasUrl({ scheme: 'http', host: 'nas.local', port: '80' }), 'http://nas.local/');
  assert.throws(() => buildNasUrl({ scheme: 'ftp', host: 'nas', port: '' }));
});

test('probe reports reachable, unreachable and mixed-content cases', async () => {
  const ok = await probeNas('http://192.168.1.50:8080/', { fetchImpl: async () => ({ type: 'opaque' }) });
  assert.equal(ok.reachable, true);
  const down = await probeNas('http://192.168.1.50:8080/', { fetchImpl: async () => { throw new TypeError('x'); } });
  assert.equal(down.reachable, false);
  assert.equal(down.reason, 'no-answer');
  const mixed = await probeNas('http://192.168.1.50:8080/', { pageProtocol: 'https:', fetchImpl: async () => { throw new Error('should not be called'); } });
  assert.equal(mixed.reason, 'mixed-content');
});

test('red status plus amber LAN gives drive, fan and volume steps and a network confirmation', () => {
  const result = assessLeds({ status: 'red', lan: 'amber' });
  assert.equal(result.level, 'red');
  assert.ok(result.steps.some((s) => /drive bay/i.test(s)));
  assert.ok(result.steps.some((s) => /fan/i.test(s)));
  assert.ok(result.steps.some((s) => /router/i.test(s)));
});

test('red-green alternation is treated as busy, not an immediate fault', () => {
  const result = assessLeds({ status: 'red-green', lan: 'amber' });
  assert.equal(result.level, 'amber');
  assert.match(result.steps[0], /busy/i);
});

test('LAN off with a green status is flagged for network attention', () => {
  const result = assessLeds({ status: 'green', lan: 'off' });
  assert.equal(result.level, 'amber');
  assert.ok(result.steps.some((s) => /Wi-Fi/.test(s)));
});

test('redacts IPs, MACs, e-mails and secret values from logs', () => {
  const raw = [
    'Login from 192.168.1.23 mac 00:11:22:AA:BB:CC',
    'contact admin@example.com',
    'password=hunter2',
    'Fan 2 stopped',
  ].join('\n');
  const out = redactLog(raw);
  assert.ok(!out.includes('192.168.1.23'));
  assert.ok(!out.includes('00:11:22'));
  assert.ok(!out.includes('admin@example.com'));
  assert.ok(!out.includes('hunter2'));
  assert.match(out, /Fan 2 stopped/);
});
