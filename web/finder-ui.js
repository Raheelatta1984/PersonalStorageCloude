// QNAP Finder tab: talks only to the companion on this phone (127.0.0.1).
// The NAS password is kept in the form for the request only and never saved.
const COMPANION = 'http://127.0.0.1:8787';

const $ = (id) => document.getElementById(id);

function setMessage(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle('error', isError);
}

async function call(path, options = {}) {
  let response;
  try {
    response = await fetch(`${COMPANION}${path}`, {
      ...options,
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new Error('Cannot reach the companion. Start it in Termux (node companion/server.mjs) and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Companion returned HTTP ${response.status}.`);
  return data;
}

export function initFinder() {
  const scanForm = $('finder-scan-form');
  if (!scanForm) return;
  const scanMsg = $('finder-scan-msg');
  const results = $('finder-results');
  const loginForm = $('finder-login-form');
  const loginMsg = $('finder-login-msg');
  const healthOut = $('finder-health');
  const refreshBtn = $('finder-refresh');
  const logoutBtn = $('finder-logout');
  let token = null;

  function showHealth(data) {
    healthOut.textContent = `System health\n${data.system}\n\nDisks (SMART)\n${data.disks}`;
    healthOut.hidden = false;
  }

  async function loadHealth() {
    setMessage(loginMsg, 'Loading health…');
    try {
      showHealth(await call(`/api/health?token=${encodeURIComponent(token)}`));
      setMessage(loginMsg, 'Health loaded. Raw NAS output is shown below; compare it with the NAS web page.');
    } catch (error) {
      setMessage(loginMsg, error.message, true);
    }
  }

  scanForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const subnet = $('finder-subnet').value.trim();
    setMessage(scanMsg, 'Scanning… this takes up to a minute.');
    results.replaceChildren();
    try {
      const { found } = await call(`/api/scan?subnet=${encodeURIComponent(subnet)}&port=8080`);
      if (!found.length) {
        setMessage(scanMsg, 'No QNAP answered on port 8080. Check the Wi-Fi/LAN and the subnet.', true);
        return;
      }
      setMessage(scanMsg, `Found ${found.length} QNAP ${found.length === 1 ? 'device' : 'devices'}. Tap one to connect.`);
      for (const item of found) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'secondary-button';
        btn.textContent = `Use ${item.host}:${item.port}`;
        btn.addEventListener('click', () => {
          $('finder-host').value = item.host;
          loginForm.hidden = false;
          $('finder-user').focus();
        });
        li.append(btn);
        results.append(li);
      }
    } catch (error) {
      setMessage(scanMsg, error.message, true);
    }
  });

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const pass = $('finder-pass');
    setMessage(loginMsg, 'Signing in…');
    try {
      const data = await call('/api/login', {
        method: 'POST',
        body: { host: $('finder-host').value.trim(), port: 8080, scheme: 'http', user: $('finder-user').value.trim(), password: pass.value },
      });
      token = data.token;
      pass.value = '';
      refreshBtn.hidden = false;
      logoutBtn.hidden = false;
      await loadHealth();
    } catch (error) {
      setMessage(loginMsg, error.message, true);
    } finally {
      pass.value = '';
    }
  });

  refreshBtn.addEventListener('click', () => { if (token) loadHealth(); });

  logoutBtn.addEventListener('click', async () => {
    if (token) await call('/api/logout', { method: 'POST', body: { token } }).catch(() => {});
    token = null;
    healthOut.hidden = true;
    healthOut.textContent = '';
    refreshBtn.hidden = true;
    logoutBtn.hidden = true;
    setMessage(loginMsg, 'Signed out.');
  });
}
