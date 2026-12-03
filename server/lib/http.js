// Minimal, dependency-free HTTP layer: routing, JSON bodies, cookies, errors, rate limits, security headers, static files.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const config = require('../config');

class HttpError extends Error {
  constructor(status, message, code, extra) { super(message); this.status = status; this.code = code || 'ERROR'; this.extra = extra; }
}
const fail = (status, message, code, extra) => { throw new HttpError(status, message, code, extra); };

// ---------- cookies ----------
const parseCookies = h => Object.fromEntries(String(h || '').split(/;\s*/).filter(Boolean).map(c => {
  const i = c.indexOf('=');
  try { return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; } catch { return [c.slice(0, i), '']; }
}));
const cookieStr = (k, v, maxAgeSec) => `${k}=${encodeURIComponent(v)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${config.prod ? '; Secure' : ''}`;

// ---------- rate limiting (in-memory sliding window; per instance) ----------
const buckets = new Map();
function rateLimit(name, key, max, windowMs) {
  const k = name + '|' + key, now = Date.now();
  const hits = (buckets.get(k) || []).filter(t => now - t < windowMs);
  if (hits.length >= max) {
    buckets.set(k, hits);
    const retry = Math.ceil((windowMs - (now - hits[0])) / 1000);
    fail(429, `Too many requests. Please try again in ${retry > 90 ? Math.ceil(retry / 60) + ' minutes' : retry + ' seconds'}.`, 'RATE_LIMITED', { retryAfter: retry });
  }
  hits.push(now);
  buckets.set(k, hits);
}
const clearLimit = (name, key) => buckets.delete(name + '|' + key);
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > 3600e3) buckets.delete(k); }, 600e3).unref();

// ---------- validation helpers ----------
const V = {
  str: (v, max = 200) => String(v ?? '').replace(/[<>]/g, '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max),
  email: v => { const e = V.str(v, 160).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : null; },
  // Indian mobile → E.164. Accepts 9876543210, 09876543210, +91 98765 43210, 919876543210.
  phoneIN: v => { const d = String(v ?? '').replace(/\D/g, '').replace(/^(91|0)(?=[6-9]\d{9}$)/, ''); return /^[6-9]\d{9}$/.test(d) ? '+91' + d : null; },
  pin: v => (/^[1-9]\d{5}$/.test(String(v ?? '').trim()) ? String(v).trim() : null),
  int: (v, min, max) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : null; },
  uuid: v => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || '')) ? String(v).toLowerCase() : null),
};

// ---------- security headers ----------
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://checkout.razorpay.com https://*.razorpay.com https://maps.googleapis.com https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://images.unsplash.com https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.googleusercontent.com https://*.razorpay.com",
  "connect-src 'self' https://*.razorpay.com https://maps.googleapis.com https://places.googleapis.com https://accounts.google.com/gsi/",
  "frame-src https://*.razorpay.com https://accounts.google.com/gsi/ https://www.google.com",
  "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
].join('; ');
function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self), payment=(self "https://checkout.razorpay.com")');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (config.prod) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

// ---------- static files ----------
const PUB = path.join(config.root, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml' };
const SPA = new Map([['/admin', 'admin.html']]);
function serveStatic(req, res, p) {
  let rel;
  try { rel = decodeURIComponent(p); } catch { res.writeHead(400); return res.end(); }
  let f = path.normalize(path.join(PUB, rel));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  let exists = false;
  try { exists = fs.statSync(f).isFile(); } catch { /* not found */ }
  if (!exists) {
    if (path.extname(p)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const spa = [...SPA.keys()].find(k => p === k || p.startsWith(k + '/'));
    f = path.join(PUB, spa ? SPA.get(spa) : 'index.html');
  }
  const ext = path.extname(f);
  const h = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Vary': 'Accept-Encoding',
    'Cache-Control': ext === '.html' ? 'no-cache' : /\.(webp|png|jpg|svg|ico)$/.test(ext) ? 'public, max-age=2592000, immutable' : 'public, max-age=3600' };
  if (/\.(html|js|css|svg|json|txt|xml)$/.test(ext) && /gzip/.test(req.headers['accept-encoding'] || '')) {
    h['Content-Encoding'] = 'gzip';
    res.writeHead(200, h);
    return fs.createReadStream(f).pipe(zlib.createGzip()).pipe(res);
  }
  res.writeHead(200, h);
  fs.createReadStream(f).pipe(res);
}

// ---------- router ----------
function createRouter() {
  const routes = [];
  const add = (method, pattern, opts, handler) => {
    if (typeof opts === 'function') { handler = opts; opts = {}; }
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handler, opts });
  };
  const match = (method, p) => {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = p.match(r.re);
      if (m) return { route: r, params: Object.fromEntries(r.keys.map((k, i) => { try { return [k, decodeURIComponent(m[i + 1])]; } catch { return [k, m[i + 1]]; } })) };
    }
    return null;
  };
  return { get: (p, o, h) => add('GET', p, o, h), post: (p, o, h) => add('POST', p, o, h), put: (p, o, h) => add('PUT', p, o, h), del: (p, o, h) => add('DELETE', p, o, h), match, routes };
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Request too large', 'TOO_LARGE')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const clientIp = req => {
  if (config.trustProxy) {
    const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xf) return xf;
  }
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
};

const newId = (bytes = 16) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const hmacHex = (data, key) => crypto.createHmac('sha256', key).update(data).digest('hex');
const safeEqual = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); };

module.exports = { HttpError, fail, parseCookies, cookieStr, rateLimit, clearLimit, V, securityHeaders, serveStatic, createRouter, readBody, clientIp, newId, sha256, hmacHex, safeEqual };
