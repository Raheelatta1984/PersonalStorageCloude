// NAS health helpers. Pure functions only (no DOM), so they can be unit tested.
// Nothing here stores passwords or sends logs anywhere; the browser only probes
// the address the user typed and keeps non-secret settings in localStorage.

// QTS web UI defaults: HTTP 8080, HTTPS 443. Standard URL ports: 80 and 443.
export const DEFAULT_PORT = { http: 8080, https: 443 };
const STANDARD_PORT = { http: 80, https: 443 };

const HOST_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

// Accepts a bare IPv4 address or hostname (for example 192.168.1.50 or nas.local).
// Rejects URLs, paths, spaces and credentials so the value cannot smuggle extra parts.
export function normalizeHost(input) {
  const value = String(input ?? '').trim();
  if (!value) return { ok: false, error: 'Enter the NAS IP address or host name.' };
  const ip = IPV4_PATTERN.exec(value);
  if (ip) {
    const valid = ip.slice(1).every((part) => Number(part) <= 255);
    return valid ? { ok: true, value } : { ok: false, error: 'That IP address is not valid.' };
  }
  if (!HOST_PATTERN.test(value)) {
    return { ok: false, error: 'Enter only the address, for example 192.168.1.50 — no http://, paths or passwords.' };
  }
  return { ok: true, value: value.toLowerCase() };
}

export function normalizePort(input, scheme) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: true, value: DEFAULT_PORT[scheme] };
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < 1 || value > 65535) {
    return { ok: false, error: 'The port must be a number from 1 to 65535.' };
  }
  return { ok: true, value };
}

export function buildNasUrl({ scheme, host, port }) {
  if (scheme !== 'http' && scheme !== 'https') throw new Error('Scheme must be http or https.');
  const h = normalizeHost(host);
  const p = normalizePort(port, scheme);
  if (!h.ok || !p.ok) throw new Error(h.error || p.error);
  const suffix = p.value === STANDARD_PORT[scheme] ? '' : `:${p.value}`;
  return `${scheme}://${h.value}${suffix}/`;
}

// Browser probe. A "no-cors" request resolves with an opaque response when the
// device answers at all, so it only proves reachability, not health or login.
export async function probeNas(url, { fetchImpl = fetch, timeoutMs = 5000, pageProtocol = 'http:' } = {}) {
  if (pageProtocol === 'https:' && url.startsWith('http:')) {
    return { reachable: false, reason: 'mixed-content', message: 'This page is served over HTTPS, so the browser blocks requests to a plain http:// LAN address. Open the app locally (npm run dev) or use the NAS https address.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetchImpl(url, { mode: 'no-cors', cache: 'no-store', signal: controller.signal });
    return { reachable: true, reason: 'responded', message: 'The NAS answered on this address. Sign in to its web interface to check health.' };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { reachable: false, reason: 'timeout', message: 'No answer within 5 seconds. Check the NAS is on, on the same Wi-Fi/LAN, and the address is right.' };
    }
    return { reachable: false, reason: 'no-answer', message: 'The NAS did not answer. It may be off, on another network, or the address or port is wrong.' };
  } finally {
    clearTimeout(timer);
  }
}

// Interprets the front-panel LEDs the user reports. `status` is the System
// Status LED ('green' | 'red' | 'red-green' | 'amber' | 'off' | 'unknown');
// `lan` is the Gigabit LAN LED ('amber' | 'off' | 'unknown').
export function assessLeds({ status = 'unknown', lan = 'unknown' } = {}) {
  const steps = [];
  let level;

  if (status === 'red') {
    level = 'red';
    steps.push(
      'Do not remove or reseat drives while the NAS is writing. Wait for any background task to finish first.',
      'Open the web interface (http://NAS-IP:8080) and sign in as an administrator. Check Storage & Snapshots for volume and disk status.',
      'Check Notification Center and System Logs for the exact alert. Copy that text into the log box below.',
      'Look at each drive bay LED. A red bay points to that drive; check its SMART health in Storage & Snapshots.',
      'Check the fan and temperature (System > Hardware). A stopped fan or high temperature can trigger red. Clear dust from the vents.',
      'If a volume is degraded, replace the failed drive with one of the same or larger capacity using the hot-swap steps in the QNAP guide, then wait for the rebuild.',
      'Back up any data you can reach before attempting repairs. Do not format or initialise drives to "fix" the alert.',
      'If the problem persists or the status is unclear, contact QNAP support with the sanitised logs below.',
    );
  } else if (status === 'red-green') {
    level = 'amber';
    steps.push(
      'Alternating red and green usually means the NAS is busy: a RAID rebuild, volume expansion, format, or firmware update. Leave it powered on and check progress in the web interface.',
      'Rebuilds on large drives can take many hours. Only act if it has been red/green with no drive activity for about 2 hours or more.',
      'If it stays red/green with no drive activity, power off, remove all drives and boot bare. If it still does not start, it may need QNAP firmware recovery. Contact QNAP support before attempting recovery.',
    );
  } else if (status === 'green') {
    level = 'green';
    steps.push('The system status LED is green. Confirm the volume is healthy in Storage & Snapshots.');
  } else if (status === 'amber') {
    level = 'amber';
    steps.push('Amber system status is unusual for this model. Check the QNAP guide for your exact model and the System Logs.');
  } else {
    level = 'unknown';
    steps.push('Tell the app the status LED colour to get specific steps.');
  }

  if (lan === 'off') {
    steps.push(
      'The LAN LED is off, so the NAS has no network link. Check the Ethernet cable, the router port and the switch.',
      'Most TS-431 models have no built-in Wi-Fi. If you use Wi-Fi, check that a supported USB Wi-Fi adapter is attached and set up. Otherwise connect the NAS to the router by Ethernet.',
    );
    if (level === 'green') level = 'amber';
  } else if (lan === 'amber') {
    steps.push('The LAN LED is amber, so the NAS has a network link. Find its IP address in your router’s device list and use it above.');
  }

  return { level, steps };
}

// Removes details that should not be shared publicly: IPv4 and MAC addresses,
// e-mail addresses, and values for secret-looking keys. Review before sharing.
export function redactLog(text) {
  return String(text ?? '')
    .replace(/^(\s*(?:password|passwd|pwd|token|secret|api[_-]?key|cookie|authorization|session(?:id)?)\s*[=:]\s*).*$/gim, '$1[REDACTED]')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '[MAC]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[IP]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL]');
}

// Ordered manual-fix checklist ids shared with the UI so progress can be saved.
export const MANUAL_STEPS = [
  { id: 'backup', text: 'Back up what you can reach before any repair.' },
  { id: 'logs', text: 'Export System Logs and Notification Center entries, then redact them.' },
  { id: 'drives', text: 'Check each drive bay LED and the drive SMART status.' },
  { id: 'fan', text: 'Check fan speed and temperature; clear dust from vents.' },
  { id: 'volume', text: 'Confirm volume status is Ready (not degraded or read-only).' },
  { id: 'network', text: 'Confirm the LAN link and the NAS IP address from the router.' },
  { id: 'support', text: 'Contact QNAP support if the fault persists or is unclear.' },
];
