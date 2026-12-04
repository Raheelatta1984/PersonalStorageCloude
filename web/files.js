// All browser requests are same-origin; the server validates the bearer token.
async function request(token, path, options = {}) {
  let response;
  try {
    response = await fetch(path, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } });
  } catch {
    throw new Error('Unable to reach the storage service. Check that the API and its proxy are running.');
  }
  if (!response.ok) {
    let detail = 'The storage service could not complete the request.';
    try {
      const data = await response.json();
      if (typeof data.detail === 'string') detail = data.detail;
    } catch { /* Do not surface arbitrary HTML or network error bodies. */ }
    const error = new Error(detail);
    error.status = response.status;
    throw error;
  }
  return response;
}
export async function getFiles(token) { return (await request(token, '/api/files')).json(); }
export async function getUsage(token) { return (await request(token, '/api/usage')).json(); }
export async function uploadFile(token, file) {
  return (await request(token, '/api/files', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) }, body: file })).json();
}
export async function downloadFile(token, id) {
  return (await request(token, `/api/files/${encodeURIComponent(id)}`)).blob();
}

export async function getOwnRequests(token) { return (await request(token, '/api/quota-requests')).json(); }
export async function requestQuota(token, limit) { return (await request(token, '/api/quota-requests', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({limit_bytes: limit})})).json(); }
export async function getAdminOwners(token) { return (await request(token, '/api/admin/owners')).json(); }
export async function getAdminRequests(token) { return (await request(token, '/api/admin/quota-requests')).json(); }
export async function setOwnerQuota(token, owner, limit) { return (await request(token, `/api/admin/owners/${encodeURIComponent(owner)}/quota`, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({limit_bytes: limit})})).json(); }
export async function approveQuotaRequest(token, id) { return (await request(token, `/api/admin/quota-requests/${encodeURIComponent(id)}/approve`, {method: 'POST'})).json(); }
export async function getAdminHealth(token) { return (await request(token, '/api/admin/health')).json(); }
