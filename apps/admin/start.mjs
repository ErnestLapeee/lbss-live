#!/usr/bin/env node
/**
 * Production admin server: static SPA + same-origin `/api` proxy.
 *
 * Why: the API sets an httpOnly `session` cookie on responses. If the browser
 * loads the admin UI from host A but calls the API on host B, mobile Safari often
 * blocks that cross-site cookie on credentialed fetches — login appears to work
 * (user from JSON) but `/admin/seasons` returns 401 and the UI shows no seasons.
 * Proxying `/api` through this host makes cookies first-party.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { injectedPublicWebOrigin } from './resolve-public-web-origin.mjs';

const require = createRequire(import.meta.url);
const httpProxy = require('http-proxy');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');
const port = parseInt(String(process.env.PORT || '4173'), 10);

function resolveUpstreamOrigin() {
  let u = (process.env.VITE_API_URL || process.env.API_URL || '').trim();
  if (!u) {
    console.error(
      '[@lbss/admin] Set API_URL (or VITE_API_URL) to your public API base, e.g. https://your-api.up.railway.app/api',
    );
    process.exit(1);
  }
  u = u.replace(/\/$/, '');
  if (!u.endsWith('/api')) u += '/api';
  return new URL(u).origin;
}

const upstreamOrigin = resolveUpstreamOrigin();

fs.mkdirSync(distDir, { recursive: true });
// Publish only a non-loopback WEB_URL / VITE_WEB_URL. A localhost value is the local
// CORS default and must not become the overlay link on the deployed admin. The page
// then uses http://localhost:3000 only when it was opened on localhost, and the
// production public site otherwise.
const publicWebOrigin = injectedPublicWebOrigin(process.env);
fs.writeFileSync(
  path.join(distDir, 'config.js'),
  `window.__LBSS_API_URL__="";\nwindow.__LBSS_WEB_URL__=${JSON.stringify(publicWebOrigin)};\n`,
  'utf8',
);

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
};

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return mime[ext] ?? 'application/octet-stream';
}

/** Resolve URL path to a file under dist; returns null if path escapes dist. */
function fileUnderDist(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent((urlPath ?? '/').split('?')[0] || '/');
  } catch {
    return null;
  }
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  const root = path.resolve(distDir);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  return abs;
}

const proxy = httpProxy.createProxyServer({
  target: upstreamOrigin,
  changeOrigin: true,
  xfwd: true,
  proxyTimeout: 120_000,
});

proxy.on('error', (err, req, res) => {
  console.error('[admin] API proxy error:', err.message);
  if (res && typeof res.writeHead === 'function' && !res.headersSent) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
  }
  if (res && typeof res.end === 'function') {
    res.end('API temporarily unavailable');
  }
});

function sendFile(req, res, filePath) {
  const asset = filePath.startsWith(path.join(distDir, 'assets') + path.sep);
  const immutable = asset && /-[\w-]{8,}\.(js|css)$/.test(filePath);
  const gzip = immutable && (req.headers['accept-encoding'] ?? '').split(',')
    .some(coding => coding.trim().toLowerCase() === 'gzip');

  function serve(file, compressed = false) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        if (compressed) return serve(filePath);
        const index = path.join(distDir, 'index.html');
        if (!asset && file !== index) return serve(index);
        res.writeHead(404, { 'Cache-Control': 'no-store' });
        return res.end('Not found');
      }
      if (immutable) res.setHeader('Vary', 'Accept-Encoding');
      if (compressed) res.setHeader('Content-Encoding', 'gzip');
      res.writeHead(200, {
        'Content-Type': contentType(compressed ? filePath : file),
        'Content-Length': st.size,
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
  }
  serve(gzip ? filePath + '.gz' : filePath, gzip);
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url ?? '').split('?')[0] || '/';
  if (urlPath.startsWith('/api/')) {
    proxy.web(req, res);
    return;
  }
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'; script-src 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }
  const filePath = fileUnderDist(req.url ?? '/');
  if (!filePath) {
    res.writeHead(403).end();
    return;
  }
  sendFile(req, res, filePath);
});

server.requestTimeout = 120_000;
server.headersTimeout = 30_000;

server.listen(port, '0.0.0.0', () => {
  console.log(`[@lbss/admin] http://0.0.0.0:${port}  static:${distDir}  /api -> ${upstreamOrigin}`);
});
