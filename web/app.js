import { calculateQuota } from './quota.js';
import { createAuthService, signInWithPassword, signOutCurrentSession } from './auth.js';
import { initNasTab } from './nas-ui.js';
import { getFiles, getUsage, uploadFile, downloadFile, getOwnRequests, requestQuota, getAdminOwners, getAdminRequests, setOwnerQuota, approveQuotaRequest, getAdminHealth } from './files.js';

const form = document.querySelector('#quota-form');
const result = document.querySelector('#result');
form.addEventListener('submit', (event) => {
  event.preventDefault();
  try {
    const values = ['limit', 'used', 'incoming'].map((id) => {
      const value = document.getElementById(id).value;
      if (!/^\d+$/.test(value)) throw new Error('Enter a non-negative whole number of bytes in each field.');
      return Number(value);
    });
    const plan = calculateQuota(...values);
    const remaining = new Intl.NumberFormat().format(plan.remaining);
    result.textContent = plan.overLimit
      ? 'The current usage is already above this proposed limit. No additional file fits.'
      : `${plan.fits ? 'This file fits' : 'This file does not fit'} within the proposed limit. ${remaining} bytes remain before this file.`;
    result.classList.toggle('error', !plan.fits);
  } catch (error) {
    result.textContent = error.message;
    result.classList.add('error');
  }
  result.hidden = false;
});

const { config, client } = createAuthService(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);
const setup = document.querySelector('#auth-setup');
const authForm = document.querySelector('#auth-form');
const sessionPanel = document.querySelector('#auth-session');
const message = document.querySelector('#auth-message');
const signIn = document.querySelector('#sign-in');
const signOut = document.querySelector('#sign-out');
const password = document.querySelector('#password');

const filesLocked = document.querySelector('#files-locked');
const filesContent = document.querySelector('#files-content');
const filesMessage = document.querySelector('#files-message');
const filesList = document.querySelector('#files-list');
const usageSummary = document.querySelector('#usage-summary');
const uploadForm = document.querySelector('#upload-form');
const uploadButton = document.querySelector('#upload-button');
const fileInput = document.querySelector('#file-input');
let activeSession = null;
let refreshGeneration = 0;

function showFilesMessage(text, isError = false) {
  filesMessage.textContent = text;
  filesMessage.classList.toggle('error', isError);
}
function resetFiles() {
  refreshGeneration++;
  filesList.replaceChildren();
  usageSummary.textContent = '';
  fileInput.value = '';
  showFilesMessage('');
  filesLocked.hidden = false;
  filesContent.hidden = true;
  document.querySelector('#family-locked').hidden = false;
  document.querySelector('#family-content').hidden = true;
  document.querySelector('#admin-content').hidden = true;
  document.querySelector('#own-requests').replaceChildren();
  document.querySelector('#admin-owners').replaceChildren();
  document.querySelector('#admin-requests').replaceChildren();
  document.querySelector('#family-message').textContent = '';
  document.querySelector('#admin-message').textContent = '';
  document.querySelector('#request-form').reset();
  document.querySelector('#admin-form').reset();
}
async function refreshFiles() {
  const session = activeSession;
  if (!session) return;
  const generation = ++refreshGeneration;
  showFilesMessage('Loading your files…');
  try {
    const [data, usage] = await Promise.all([getFiles(session.access_token), getUsage(session.access_token)]);
    if (generation !== refreshGeneration || session !== activeSession) return;
    usageSummary.textContent = `${new Intl.NumberFormat().format(usage.used_bytes)} of ${new Intl.NumberFormat().format(usage.limit_bytes)} bytes used`;
    filesList.replaceChildren();
    if (!data.files.length) {
      const empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = 'No files yet.';
      filesList.append(empty);
    }
    for (const file of data.files) {
      const row = document.createElement('li');
      const name = document.createElement('span');
      const size = document.createElement('span');
      const download = document.createElement('button');
      name.className = 'file-name'; name.textContent = file.name;
      size.className = 'file-size'; size.textContent = `${new Intl.NumberFormat().format(file.size)} bytes`;
      download.type = 'button'; download.textContent = 'Download';
      download.addEventListener('click', async () => {
        if (!activeSession) return;
        const requestedSession = activeSession;
        download.disabled = true;
        try {
          const blob = await downloadFile(requestedSession.access_token, file.id);
          if (requestedSession !== activeSession) return;
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url; link.download = file.name; link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) { if (requestedSession === activeSession) showFilesMessage(error.message, true); }
        finally { download.disabled = false; }
      });
      row.append(name, size, download); filesList.append(row);
    }
    showFilesMessage('');
    return true;
  } catch (error) {
    if (generation !== refreshGeneration || session !== activeSession) return;
    filesList.replaceChildren(); usageSummary.textContent = 'Storage unavailable';
    showFilesMessage(error.message || 'Could not reach the storage service.', true);
  }
}
document.querySelector('#files-refresh').addEventListener('click', refreshFiles);
uploadForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!activeSession || !fileInput.files.length) return;
  const session = activeSession;
  uploadButton.disabled = true;
  showFilesMessage('Uploading…');
  try {
    await uploadFile(session.access_token, fileInput.files[0]);
    if (session !== activeSession) return;
    fileInput.value = '';
    const refreshed = await refreshFiles();
    if (refreshed && session === activeSession) showFilesMessage('Upload complete.');
  } catch (error) { if (session === activeSession) showFilesMessage(error.message || 'Upload failed.', true); }
  finally { uploadButton.disabled = false; }
});

if (!client) {
  setup.textContent = `${config.message} Add the project URL and publishable key to your local environment to enable sign-in. See the README for setup.`;
  setup.hidden = false;
} else {
  // Do not expose user-controlled text as HTML.
  client.auth.onAuthStateChange((_event, session) => {
    authForm.hidden = Boolean(session);
    sessionPanel.hidden = !session;
    document.querySelector('#session-email').textContent = session?.user?.email || '';
    message.textContent = '';
    activeSession = session;
    if (!session) { resetFiles(); }
    else {
      filesLocked.hidden = true; filesContent.hidden = false;
      document.querySelector('#family-locked').hidden = true;
      document.querySelector('#family-content').hidden = false;
      // Avoid Supabase auth calls inside its synchronous auth callback.
      setTimeout(() => { refreshFiles(); refreshFamily(); }, 0);
    }
  });
  authForm.hidden = false;
  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.textContent = '';
    signIn.disabled = true;
    try {
      const { error } = await signInWithPassword(client, document.querySelector('#email').value.trim(), password.value);
      if (error) message.textContent = 'Unable to sign in. Check your details and project configuration, then try again.';
    } catch {
      message.textContent = 'Unable to reach the sign-in service. Please try again.';
    } finally {
      password.value = '';
      signIn.disabled = false;
    }
  });
  signOut.addEventListener('click', async () => {
    message.textContent = '';
    signOut.disabled = true;
    try {
      const { error } = await signOutCurrentSession(client);
      if (error) message.textContent = 'Unable to sign out. Please try again.';
    } catch {
      message.textContent = 'Unable to reach the sign-in service. Please try again.';
    } finally {
      signOut.disabled = false;
    }
  });
}

// Family controls are backed by server-side authorization, not UI visibility.

function readByteInput(id) {
  const raw = document.getElementById(id).value;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value)) throw new Error('Enter a non-negative whole number of bytes within the safe integer range.');
  return value;
}
function rowText(list, text) {
  const row = document.createElement('li');
  const span = document.createElement('span');
  span.className = 'file-name'; span.textContent = text; row.append(span); list.append(row);
  return row;
}
async function refreshFamily() {
  const session = activeSession;
  if (!session) return;
  const memberMessage = document.querySelector('#family-message');
  try {
    const data = await getOwnRequests(session.access_token);
    if (activeSession !== session) return;
    const list = document.querySelector('#own-requests'); list.replaceChildren();
    for (const item of data.requests) rowText(list, `${new Intl.NumberFormat().format(item.requested_bytes)} bytes — ${item.state}`);
    memberMessage.textContent = '';
  } catch (error) { if (activeSession === session) memberMessage.textContent = error.message; }
  try {
    const [owners, requests, health] = await Promise.all([getAdminOwners(session.access_token), getAdminRequests(session.access_token), getAdminHealth(session.access_token)]);
    if (activeSession !== session) return;
    document.querySelector('#admin-content').hidden = false;
    const ownerList = document.querySelector('#admin-owners'); ownerList.replaceChildren();
    for (const owner of owners.owners) rowText(ownerList, `${owner.owner_id} — ${new Intl.NumberFormat().format(owner.used_bytes)} / ${new Intl.NumberFormat().format(owner.limit_bytes)} bytes`);
    const requestList = document.querySelector('#admin-requests'); requestList.replaceChildren();
    if (!requests.requests.length) rowText(requestList, 'No pending requests.');
    for (const item of requests.requests) {
      const row = rowText(requestList, `${item.owner_id} — ${new Intl.NumberFormat().format(item.requested_bytes)} bytes`);
      const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Approve';
      button.addEventListener('click', async () => {
        if (session !== activeSession) return;
        button.disabled = true;
        try { await approveQuotaRequest(session.access_token, item.id); if (session === activeSession) await refreshFamily(); }
        catch (error) { if (session === activeSession) document.querySelector('#admin-message').textContent = error.message; }
        finally { button.disabled = false; }
      });
      row.append(button);
    }
    const fs = health.object_filesystem;
    document.querySelector('#health-summary').textContent = `Catalog: ${health.catalog_ok ? 'check passed' : 'check failed'} · Filesystem: ${fs.available ? `${new Intl.NumberFormat().format(fs.free_bytes)} bytes free` : 'unavailable'} · Pending uploads: ${health.pending_uploads}`;
  } catch (error) {
    if (activeSession !== session) return;
    document.querySelector('#admin-content').hidden = true;
    if (error.status !== 403) document.querySelector('#family-message').textContent = 'Could not load administrator checks.';
  }
}
document.querySelector('#request-form').addEventListener('submit', async event => {
  event.preventDefault();
  const session = activeSession; if (!session) return;
  const message = document.querySelector('#family-message');
  const button = event.currentTarget.querySelector('button'); button.disabled = true;
  try { await requestQuota(session.access_token, readByteInput('requested-bytes')); if (session === activeSession) { event.target.reset(); await refreshFamily(); message.textContent = 'Request submitted.'; } }
  catch (error) { if (session === activeSession) message.textContent = error.message; }
  finally { button.disabled = false; }
});
document.querySelector('#admin-form').addEventListener('submit', async event => {
  event.preventDefault();
  const session = activeSession; if (!session) return;
  const message = document.querySelector('#admin-message');
  const button = event.currentTarget.querySelector('button'); button.disabled = true;
  try { await setOwnerQuota(session.access_token, document.querySelector('#admin-owner').value.trim(), readByteInput('admin-limit')); if (session === activeSession) { event.target.reset(); await refreshFamily(); message.textContent = 'Allocation updated.'; } }
  catch (error) { if (session === activeSession) message.textContent = error.message; }
  finally { button.disabled = false; }
});
document.querySelector('#admin-refresh').addEventListener('click', refreshFamily);

initNasTab();
