import { createClient } from '@supabase/supabase-js';

// Accept modern publishable keys and legacy JWT anon keys, never secret keys.
export function isPublicKey(key) {
  if (typeof key !== 'string') return false;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  try {
    const parts = key.split('.');
    if (parts.length !== 3 || !parts.every(Boolean)) return false;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.role === 'anon';
  } catch {
    return false;
  }
}

export function validateAuthConfig(url, key) {
  if (!url && !key) return { configured: false, message: 'Supabase is not configured yet.' };
  if (!url || !key) return { configured: false, message: 'Both the Supabase project URL and publishable key are required.' };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) throw new Error();
  } catch {
    return { configured: false, message: 'The Supabase project URL must be a valid HTTPS origin.' };
  }
  if (!isPublicKey(key)) return { configured: false, message: 'Use a Supabase publishable key or legacy anon key, never a secret or service role key.' };
  return { configured: true, message: '' };
}

export function createAuthService(url, key, clientFactory = createClient) {
  const config = validateAuthConfig(url, key);
  if (!config.configured) return { config, client: null };
  const client = clientFactory(url, key, {
    auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
  });
  return { config, client };
}

export function signInWithPassword(client, email, password) {
  return client.auth.signInWithPassword({ email, password });
}

export function signOutCurrentSession(client) {
  // Do not sign the user out on all their other devices.
  return client.auth.signOut({ scope: 'local' });
}
