// FIGLO web server: API + static site + admin, with the job worker and scheduler running in-process by default.
'use strict';
const http = require('http');
const crypto = require('crypto');
const config = require('./config');
const log = require('./lib/log');

if (config.problems.length) {
  for (const p of config.problems) log.error('config_problem', { problem: p });
  log.error('refusing_to_start', { hint: 'Fix the configuration problems above (see .env.example).' });
  process.exit(1);
}

const { pool } = require('./db');
const { migrate } = require('./db/migrate');
const { seed } = require('./db/seed');
const queue = require('./lib/queue');
const { HttpError, parseCookies, cookieStr, rateLimit, securityHeaders, serveStatic, readBody, clientIp } = require('./lib/http');
const { captureException, recordRequest, alert } = require('./lib/alerts');
const auth = require('./services/auth');
const watchdog = require('./services/watchdog');
const router = require('./routes');

const appOrigin = new URL(config.appUrl).origin;
const allowedOrigins = new Set([appOrigin, appOrigin.replace('://', '://www.'), ...(config.prod ? [] : ['http://localhost:' + config.port, 'http://127.0.0.1:' + config.port])]);

function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function handle(req, res) {
  const started = process.hrtime.bigint();
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const traceId = /^[\w-]{8,64}$/.test(req.headers['x-request-id'] || '') ? req.headers['x-request-id'] : crypto.randomUUID();
  res.setHeader('X-Request-Id', traceId);
  securityHeaders(res);

  // Canonical host (www → apex) in production.
  if (config.prod && req.headers.host && req.headers.host.startsWith('www.')) {
    res.writeHead(301, { Location: appOrigin + req.url });
    return res.end();
  }

  const isApi = p.startsWith('/api/') || p === '/health' || p === '/ready';
  if (!isApi) return serveStatic(req, res, p);

  const ip = clientIp(req);
  const store = { traceId, ip, ua: req.headers['user-agent'] || '', path: p, method: req.method };
  return log.run(store, async () => {
    let status = 200;
    try {
      const m = router.match(req.method, p);
      if (!m) throw new HttpError(404, 'Not found', 'NOT_FOUND');
      const opts = m.route.opts || {};
      rateLimit('api', ip, 900, 5 * 60e3);

      const cookies = parseCookies(req.headers.cookie);
      const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const isApp = !!bearer || req.headers['x-figlo-client'] === 'app';
      const token = opts.webhook ? null : bearer || cookies.fg_s || null;
      const setCookies = [];

      // CSRF: state-changing browser requests must be JSON and same-origin. Webhooks are exempt (they're signature-checked).
      let raw = '', body = {};
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (!opts.webhook) {
          if (!/application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON body required', 'BAD_CONTENT_TYPE');
          const origin = req.headers.origin;
          if (origin && !bearer && !allowedOrigins.has(origin)) throw new HttpError(403, 'Cross-site request blocked', 'BAD_ORIGIN');
        }
        raw = await readBody(req);
        if (raw) { try { body = JSON.parse(raw); } catch { if (!opts.webhook) throw new HttpError(400, 'Invalid JSON', 'BAD_JSON'); } }
        if (body === null || typeof body !== 'object') body = {};
      }

      let guest = cookies.fg_g;
      if (!opts.webhook && (!guest || !/^[a-f0-9]{24}$/.test(guest))) { guest = crypto.randomBytes(12).toString('hex'); setCookies.push(cookieStr('fg_g', guest, 90 * 86400)); }
      const user = token ? await auth.sessionUser(token) : null;
      if (token && !user && cookies.fg_s && !bearer) setCookies.push(cookieStr('fg_s', '', 0));
      if (user) store.userId = user.id;

      const out = { headers: {}, status: 200, kind: 'json' };
      const ctx = {
        req, res, url, query: url.searchParams, params: m.params, body, raw, ip, ua: store.ua, traceId, token, isApp,
        user, guestOwner: 'g:' + guest, owner: user ? 'u:' + user.id : 'g:' + guest,
        setCookie: (k, v, age) => setCookies.push(cookieStr(k, v, age)),
        html: h => Object.assign(out, { kind: 'html', value: h }),
        text: t => Object.assign(out, { kind: 'text', value: String(t) }),
        csv: (c, name) => Object.assign(out, { kind: 'csv', value: c, name }),
        redirect: loc => Object.assign(out, { kind: 'redirect', value: loc }),
      };
      const result = await m.route.handler(ctx);
      if (setCookies.length) res.setHeader('Set-Cookie', setCookies);
      if (out.kind === 'html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(out.value); }
      if (out.kind === 'text') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(out.value); }
      if (out.kind === 'csv') { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${out.name}"` }); return res.end(out.value); }
      if (out.kind === 'redirect') { status = 302; res.writeHead(302, { Location: out.value }); return res.end(); }
      send(res, 200, result === undefined ? { ok: true } : result);
    } catch (err) {
      if (err instanceof HttpError) {
        status = err.status;
        const h = err.extra && err.extra.retryAfter ? { 'Retry-After': String(err.extra.retryAfter) } : {};
        send(res, err.status, { error: err.message, code: err.code, traceId }, h);
      } else if (err && (err.code === '55P03' || err.code === '57014')) { // lock / statement timeout under heavy contention
        status = 503;
        log.warn('db_busy', { err: err.message });
        send(res, 503, { error: 'We are very busy right now. Please try again in a moment.', code: 'BUSY', traceId }, { 'Retry-After': '3' });
      } else {
        status = 500;
        captureException(err, { route: p });
        send(res, 500, { error: 'Something went wrong on our side. Please try again.', code: 'SERVER_ERROR', traceId });
      }
    } finally {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      recordRequest(status, ms);
      if (p !== '/health') log[status >= 500 ? 'error' : 'info']('http', { method: req.method, path: p, status, ms: +ms.toFixed(1), userId: store.userId });
    }
  });
}

let server;
async function start() {
  for (const w of config.warnings) log.warn('config_warning', { warning: w });
  await migrate();
  await seed();
  server = http.createServer((req, res) => handle(req, res).catch(err => { captureException(err); send(res, 500, { error: 'Server error' }); }));
  server.keepAliveTimeout = 65e3;
  server.headersTimeout = 66e3;
  server.requestTimeout = 30e3;
  await new Promise(ok => server.listen(config.port, ok));
  if (config.runWorker) { queue.start(); watchdog.startScheduler(); }
  log.info('figlo_started', { url: config.appUrl, port: config.port, env: config.env, release: config.release, worker: config.runWorker,
    payments: config.has.razorpay ? (config.razorpay.keyId.startsWith('rzp_test') ? 'razorpay-test' : 'razorpay-live') : config.commerce.demoPayments ? 'demo' : 'disabled',
    shipping: config.has.shiprocket ? 'shiprocket' : 'manual', whatsapp: config.has.whatsapp, email: config.has.email });
  return server;
}

async function shutdown(signal) {
  log.info('shutting_down', { signal });
  queue.stop();
  watchdog.stopScheduler();
  if (server) await new Promise(ok => server.close(ok));
  await pool.end().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', err => { captureException(err instanceof Error ? err : new Error(String(err)), { source: 'unhandledRejection' }); });
process.on('uncaughtException', err => { captureException(err, { source: 'uncaughtException' }); alert('uncaught', 'Uncaught exception: ' + err.message, { level: 'critical' }); });

if (require.main === module) start().catch(err => { log.error('startup_failed', { err }); process.exit(1); });

module.exports = { start, handle };
