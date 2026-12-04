import test from 'node:test';
import assert from 'node:assert/strict';
import { getFiles, uploadFile, downloadFile } from '../web/files.js';

test('file requests use relative URLs and the session bearer token', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (...args) => { calls.push(args); return new Response(JSON.stringify({files: []}), {status: 200}); };
  try {
    await getFiles('example-token');
    await uploadFile('example-token', {name: 'family photo.jpg'});
    assert.equal(calls[0][0], '/api/files');
    assert.equal(calls[0][1].headers.Authorization, 'Bearer example-token');
    assert.equal(calls[1][1].headers['X-File-Name'], 'family%20photo.jpg');
    assert.equal(calls[1][1].method, 'POST');
  } finally { globalThis.fetch = original; }
});

test('errors are surfaced without rendering markup', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({detail: 'Storage quota exceeded'}), {status: 409});
  try { await assert.rejects(downloadFile('token', 'file-id'), /Storage quota exceeded/); }
  finally { globalThis.fetch = original; }
});

test('administration changes use same-origin endpoints with bearer authentication', async () => {
  const { setOwnerQuota, approveQuotaRequest } = await import('../web/files.js');
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (...args) => { calls.push(args); return new Response('{"ok":true}', {status: 200}); };
  try {
    await setOwnerQuota('token', 'member-id', 2000);
    await approveQuotaRequest('token', 'request-id');
    assert.equal(calls[0][0], '/api/admin/owners/member-id/quota');
    assert.deepEqual(JSON.parse(calls[0][1].body), {limit_bytes: 2000});
    assert.equal(calls[0][1].headers.Authorization, 'Bearer token');
    assert.equal(calls[1][0], '/api/admin/quota-requests/request-id/approve');
  } finally { globalThis.fetch = original; }
});

test('network failures produce a useful storage-service error', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('network unavailable'); };
  try { await assert.rejects(getFiles('test-token'), /Unable to reach the storage service/); }
  finally { globalThis.fetch = original; }
});
