import { normalizeHost, normalizePort, buildNasUrl, probeNas, assessLeds, redactLog, MANUAL_STEPS } from './nas.js';

const SETTINGS_KEY = 'personalCloud.nas.settings';
const STEPS_KEY = 'personalCloud.nas.steps';

const $ = (id) => document.getElementById(id);

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function setMessage(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function renderSteps(list, steps) {
  list.replaceChildren();
  for (const text of steps) {
    const item = document.createElement('li');
    const span = document.createElement('span');
    span.className = 'file-name';
    span.textContent = text;
    item.append(span);
    list.append(item);
  }
}

export function initNasTab() {
  const form = $('nas-form');
  if (!form) return;

  // Restore non-secret connection settings only.
  const saved = loadJson(SETTINGS_KEY, {});
  $('nas-host').value = saved.host || '';
  $('nas-scheme').value = saved.scheme === 'https' ? 'https' : 'http';
  $('nas-port').value = saved.port || '';

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const connection = $('nas-connection');
    const host = normalizeHost($('nas-host').value);
    const scheme = $('nas-scheme').value;
    const port = normalizePort($('nas-port').value, scheme);
    if (!host.ok || !port.ok) { setMessage(connection, host.error || port.error, true); return; }
    const url = buildNasUrl({ scheme, host: host.value, port: port.value });
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ host: host.value, scheme, port: $('nas-port').value.trim() }));
    const button = form.querySelector('button');
    button.disabled = true;
    setMessage(connection, 'Checking…');
    try {
      const result = await probeNas(url, { pageProtocol: window.location.protocol });
      setMessage(connection, `${result.reachable ? '✔ Reachable' : '✖ Not reachable'}: ${result.message}`, !result.reachable);
    } finally {
      button.disabled = false;
    }
  });

  $('led-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const { level, steps } = assessLeds({ status: $('led-status').value, lan: $('led-lan').value });
    const labels = { red: 'Needs attention', amber: 'Watch closely', green: 'Looks normal', unknown: 'Unknown' };
    setMessage($('led-level'), `Overall: ${labels[level]}`, level === 'red');
    renderSteps($('led-steps'), steps);
  });

  // Manual fix checklist with saved progress.
  const done = new Set(loadJson(STEPS_KEY, []));
  const stepList = $('manual-steps');
  stepList.replaceChildren();
  for (const step of MANUAL_STEPS) {
    const item = document.createElement('li');
    const label = document.createElement('label');
    label.className = 'check-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = done.has(step.id);
    box.addEventListener('change', () => {
      if (box.checked) done.add(step.id); else done.delete(step.id);
      localStorage.setItem(STEPS_KEY, JSON.stringify([...done]));
    });
    const text = document.createElement('span');
    text.className = 'file-name';
    text.textContent = step.text;
    label.append(box, text);
    item.append(label);
    stepList.append(item);
  }

  // Log redaction: runs entirely in the browser; nothing is uploaded.
  const logInput = $('log-input');
  const output = $('log-output');
  const copyButton = $('log-copy');
  const downloadButton = $('log-download');
  let redacted = '';

  $('log-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 1024 * 1024) { setMessage($('nas-connection'), 'Log files must be 1 MB or smaller.', true); return; }
    logInput.value = await file.text();
  });

  $('log-redact').addEventListener('click', () => {
    redacted = redactLog(logInput.value);
    output.textContent = redacted || 'Nothing to redact.';
    output.hidden = false;
    copyButton.disabled = !redacted;
    downloadButton.disabled = !redacted;
  });

  copyButton.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(redacted); setMessage($('nas-connection'), 'Redacted logs copied.'); }
    catch { setMessage($('nas-connection'), 'Copy failed. Select the text and copy it manually.', true); }
  });

  downloadButton.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([redacted], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'nas-logs-redacted.txt'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
