// QNAP Finder companion server. Runs on the phone (Termux) or a PC on the LAN.
// Binds to 127.0.0.1 only, so the NAS password never leaves the device except to the NAS itself.
//   ALLOWED_ORIGINS  comma-separated origins of the web app (default: localhost dev and *.vercel.app)
//   COMPANION_PORT   default 8787
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  isPrivateSubnet,
  isAllowedOrigin,
  scanSubnet,
  loginNas,
  logoutNas,
  fetchHealth,
} from './lib.mjs';

const PORT = Number(process.env.COMPANION_PORT || 8787);
const SESSION_MS = 15 * 60 * 1000;
const MAX_BODY = 8 * 1024;

const allowed = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : ['http://localhost:5173', /^https:\/\/[a-z0-9-]+\.vercel\.app$/i];

const sessions = new Map(); // token -> { base, sid, expires }

function purgeSessions() {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (session.expires < now) sessions.delete(token);
  }
}

function send(req, res, status, payload) {
  const origin = req.headers.origin;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin && isAllowedOrigin(origin, allowed)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers.Vary = 'Origin';
    if (req.headers['access-control-request-private-network']) {
      headers['Access-Control-Allow-Private-Network'] = 'true';
    }
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('Request too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('Invalid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === 'OPTIONS') return send(req, res, 204, {});
  purgeSessions();

  try {
    if (req.method === 'GET' && url.pathname === '/api/scan') {
      const prefix = url.searchParams.get('subnet') || '';
      if (!isPrivateSubnet(prefix)) return send(req, res, 400, { error: 'Enter a private subnet such as 192.168.1.' });
      const port = Number(url.searchParams.get('port') || 8080);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return send(req, res, 400, { error: 'Invalid port.' });
      const found = await scanSubnet(prefix, { port });
      return send(req, res, 200, { found });
    }

    if (req.method === 'POST' && url.pathname === '/api/login') {
      const body = await readJson(req);
      const host = String(body.host || '');
      const port = Number(body.port || 8080);
      const scheme = body.scheme === 'https' ? 'https' : 'http';
      const parts = host.split('.');
      const hostOk = parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
        && isPrivateSubnet(parts.slice(0, 3).join('.'));
      if (!hostOk) return send(req, res, 400, { error: 'Use the NAS private IP address, such as 192.168.1.50.' });
      const base = `${scheme}://${host}:${port}`;
      const result = await loginNas({ base, user: String(body.user || ''), password: String(body.password || '') });
      if (!result.ok) return send(req, res, 401, { error: result.error });
      const token = randomUUID();
      sessions.set(token, { base, sid: result.sid, expires: Date.now() + SESSION_MS });
      return send(req, res, 200, { token });
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      const session = sessions.get(url.searchParams.get('token') || '');
      if (!session) return send(req, res, 401, { error: 'Not signed in or the session expired.' });
      const health = await fetchHealth({ base: session.base, sid: session.sid });
      return send(req, res, 200, health);
    }

    if (req.method === 'POST' && url.pathname === '/api/logout') {
      const body = await readJson(req);
      const session = sessions.get(String(body.token || ''));
      if (session) {
        await logoutNas({ base: session.base, sid: session.sid });
        sessions.delete(String(body.token));
      }
      return send(req, res, 200, { ok: true });
    }

    return send(req, res, 404, { error: 'Not found.' });
  } catch (error) {
    return send(req, res, 500, { error: error?.message || 'Companion error.' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`QNAP Finder companion listening on http://127.0.0.1:${PORT}`);
});
