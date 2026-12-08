// Paperless Capture server: serves the app and forwards /api/* to your Paperless-ngx.
// No dependencies. Holds no secrets: the browser sends its own Paperless API token,
// and requests only ever go to the PAPERLESS_URL you configure here.
//
//   PAPERLESS_URL=http://paperless.lan:8000 node server.js
//
// Optional: PORT (default 8484), HOST (default 0.0.0.0),
//           TLS_CERT / TLS_KEY (PEM paths) to serve HTTPS so phones get offline mode + share target.

'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

loadDotEnv(path.join(__dirname, '.env'));

const PAPERLESS_URL = (process.env.PAPERLESS_URL || '').replace(/\/+$/, '');
const PORT = Number(process.env.PORT || 8484);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!PAPERLESS_URL) {
  console.error('Set PAPERLESS_URL (e.g. in .env) to your Paperless-ngx address, like http://paperless.lan:8000');
  process.exit(1);
}
const upstream = new URL(PAPERLESS_URL);
const upstreamClient = upstream.protocol === 'https:' ? https : http;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream',
};

// Headers that should not be passed between hops.
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host',
  'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'cookie', 'origin', 'referer']);

function proxy(req, res) {
  const target = new URL(req.url, PAPERLESS_URL + '/');
  // Only /api/ paths on the configured host. Never anywhere else.
  if (!target.pathname.startsWith('/api/') || target.host !== upstream.host) {
    res.writeHead(400).end('Bad proxy path');
    return;
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  headers.host = upstream.host;

  const out = upstreamClient.request(target, { method: req.method, headers, timeout: 120000 }, (up) => {
    const h = {};
    for (const [k, v] of Object.entries(up.headers)) if (!HOP.has(k) && k !== 'set-cookie') h[k] = v;
    h['cache-control'] = 'no-store';
    res.writeHead(up.statusCode || 502, h);
    up.pipe(res);
  });
  out.on('timeout', () => out.destroy(new Error('Upstream timeout')));
  out.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Paperless unreachable: ' + err.message }));
  });
  req.pipe(out);
}

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/' || p === '/share') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) return res.writeHead(403).end();
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(404).end('Not found');
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      // Documents never leave for third parties: the page may only talk to this server.
      'content-security-policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; font-src 'self' data:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self'",
    });
    res.end(data);
  });
}

function handler(req, res) {
  if (req.url.startsWith('/api/')) return proxy(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  if (req.url === '/app-config.json') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ paperlessWebUrl: (process.env.PAPERLESS_PUBLIC_URL || PAPERLESS_URL).replace(/\/+$/, '') }));
  }
  serveStatic(req, res);
}

const tls = process.env.TLS_CERT && process.env.TLS_KEY
  ? { cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY) }
  : null;
const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
server.requestTimeout = 0; // large uploads from slow phones
server.listen(PORT, HOST, () => {
  console.log(`Paperless Capture on ${tls ? 'https' : 'http'}://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  ->  ${PAPERLESS_URL}`);
});

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
