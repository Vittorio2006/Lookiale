/**
 * Lookiale v4.0.0 — Server HTTP/HTTPS locale zero-dipendenze (Node.js >= 18)
 * Uso: node server.mjs [--port 8080] [--https]
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
const portIdx = args.indexOf('--port');
const PORT = portIdx !== -1 && args[portIdx + 1] ? Number(args[portIdx + 1]) : 8080;
const USE_HTTPS = args.includes('--https');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown; charset=utf-8'
};

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

function handleRequest(req, res) {
  const rawUrl = decodeURIComponent((req.url || '/').split('?')[0]);
  const relPath = rawUrl === '/' ? '/index.html' : rawUrl;
  const safePath = path.normalize(path.join(__dirname, relPath));

  if (safePath !== __dirname && !safePath.startsWith(__dirname + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Accesso negato');
    return;
  }

  fs.readFile(safePath, (err, content) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err.code === 'ENOENT' ? 'File non trovato' : 'Errore interno del server');
      return;
    }
    const base = path.basename(safePath).toLowerCase();
    const ext = path.extname(safePath).toLowerCase();
    const contentType = base === 'manifest.json'
      ? 'application/manifest+json; charset=utf-8'
      : (MIME_TYPES[ext] || 'application/octet-stream');

    const headers = {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'camera=(self), microphone=(self)'
    };
    if (base === 'sw.js') {
      headers['Service-Worker-Allowed'] = '/';
    }

    res.writeHead(200, headers);
    res.end(content);
  });
}

let server;
let scheme = 'http';
if (USE_HTTPS && fs.existsSync(path.join(__dirname, 'cert.pem')) && fs.existsSync(path.join(__dirname, 'key.pem'))) {
  server = https.createServer({
    cert: fs.readFileSync(path.join(__dirname, 'cert.pem')),
    key: fs.readFileSync(path.join(__dirname, 'key.pem'))
  }, handleRequest);
  scheme = 'https';
} else {
  if (USE_HTTPS) {
    console.warn('[AVVISO] cert.pem / key.pem non trovati: avvio in HTTP.');
  }
  server = http.createServer(handleRequest);
}

server.listen(PORT, '0.0.0.0', () => {
  const ip = getLanIp();
  console.log('Lookiale v4.0.0 attivo (zero-UI autonomo):');
  console.log(`  Desktop : ${scheme}://localhost:${PORT}`);
  console.log(`  Demo    : ${scheme}://localhost:${PORT}/?demo=1`);
  console.log(`  Mobile  : ${scheme}://${ip}:${PORT}`);
});
