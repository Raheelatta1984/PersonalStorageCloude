// QNAP Finder companion: pure helpers (no network calls at import time).
// Endpoints follow QNAP's QTS CGI API used by QTS web pages:
//   POST /cgi-bin/authLogin.cgi        user + base64 password -> <authSid>
//   GET  /cgi-bin/management/manaRequest.cgi?subfunc=sysinfo&sysHealth=1
//   GET  /cgi-bin/disk/qsmart.cgi?func=all_hd_data
//   GET  /cgi-bin/authLogout.cgi?logout=1
// These are not validated on every firmware; responses are returned raw.

const PRIVATE_PREFIX = /^(10\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3})$/;

export function isPrivateSubnet(prefix) {
  const value = String(prefix ?? '').trim();
  if (!PRIVATE_PREFIX.test(value)) return false;
  return value.split('.').every((part) => Number(part) <= 255);
}

// Hosts for a /24 prefix such as "192.168.1" (x.x.x.1 to x.x.x.254).
export function hostsForSubnet(prefix) {
  if (!isPrivateSubnet(prefix)) throw new Error('Subnet must be a private range such as 192.168.1.');
  const hosts = [];
  for (let i = 1; i <= 254; i += 1) hosts.push(`${prefix}.${i}`);
  return hosts;
}

// Checks a 3-octet private prefix, so a scan cannot wander onto other networks.
export function isAllowedOrigin(origin, allowed) {
  if (!origin) return false;
  return allowed.some((rule) => (rule instanceof RegExp ? rule.test(origin) : rule === origin));
}

export function parseAuthSid(xml) {
  const text = String(xml ?? '');
  const passed = /<authPassed>\s*(?:<!\[CDATA\[)?\s*(\d)/.exec(text);
  const sid = /<authSid>\s*(?:<!\[CDATA\[)?\s*([A-Za-z0-9]+)\s*(?:\]\]>)?\s*<\/authSid>/.exec(text);
  if (!sid || (passed && passed[1] !== '1')) return { ok: false, error: 'Login failed. Check the username and password.' };
  return { ok: true, sid: sid[1] };
}

// Removes session ids from any text before it leaves the companion.
export function redactSid(text, sid) {
  const value = String(text ?? '');
  if (!sid) return value;
  return value.split(sid).join('[SID]');
}

// Probe one host. A QTS web page contains "QNAP" or "QTS" in its markup.
export async function probeHost(host, port, { fetchImpl = fetch, timeoutMs = 1500 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`http://${host}:${port}/`, { signal: controller.signal, redirect: 'manual' });
    const body = (await response.text()).slice(0, 20000);
    if (/QNAP|QTS/i.test(body)) return { host, port, found: true };
    return { host, port, found: false };
  } catch {
    return { host, port, found: false };
  } finally {
    clearTimeout(timer);
  }
}

// Scan with limited concurrency so the phone's network is not flooded.
export async function scanSubnet(prefix, { port = 8080, fetchImpl = fetch, concurrency = 32, timeoutMs = 1500 } = {}) {
  const hosts = hostsForSubnet(prefix);
  const found = [];
  let index = 0;
  async function worker() {
    while (index < hosts.length) {
      const host = hosts[index];
      index += 1;
      const result = await probeHost(host, port, { fetchImpl, timeoutMs });
      if (result.found) found.push({ host, port });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return found.sort((a, b) => Number(a.host.split('.').pop()) - Number(b.host.split('.').pop()));
}

export async function loginNas({ base, user, password, fetchImpl = fetch }) {
  if (!user || !password) return { ok: false, error: 'Enter the NAS username and password.' };
  const body = new URLSearchParams({
    user,
    pwd: Buffer.from(String(password), 'utf8').toString('base64'),
  });
  const response = await fetchImpl(`${base}/cgi-bin/authLogin.cgi`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'manual',
  });
  if (!response.ok) return { ok: false, error: `The NAS returned HTTP ${response.status} for login.` };
  return parseAuthSid(await response.text());
}

export async function logoutNas({ base, sid, fetchImpl = fetch }) {
  try {
    await fetchImpl(`${base}/cgi-bin/authLogout.cgi?logout=1&sid=${encodeURIComponent(sid)}`, { redirect: 'manual' });
  } catch {
    // Logging out is best effort; the companion drops the session either way.
  }
}

export async function fetchHealth({ base, sid, fetchImpl = fetch }) {
  const enc = encodeURIComponent(sid);
  const [system, disks] = await Promise.all([
    fetchImpl(`${base}/cgi-bin/management/manaRequest.cgi?subfunc=sysinfo&sysHealth=1&sid=${enc}`),
    fetchImpl(`${base}/cgi-bin/disk/qsmart.cgi?func=all_hd_data&sid=${enc}`),
  ]);
  return {
    system: redactSid(await system.text(), sid),
    disks: redactSid(await disks.text(), sid),
  };
}
