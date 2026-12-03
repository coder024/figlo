// Ops alerting (Slack / Google Chat incoming webhook) and lightweight Sentry error reporting — no SDK needed.
'use strict';
const crypto = require('crypto');
const config = require('../config');
const log = require('./log');

const lastSent = new Map();

// Throttled: the same key alerts at most once per `everyMs` (default 10 min) so an outage doesn't flood the channel.
async function alert(key, text, { level = 'warn', everyMs = 10 * 60e3, fields = {} } = {}) {
  log[level === 'critical' ? 'error' : 'warn']('ops_alert', { key, text, ...fields });
  const now = Date.now();
  if (now - (lastSent.get(key) || 0) < everyMs) return false;
  lastSent.set(key, now);
  if (!config.ops.alertWebhook) return false;
  const icon = level === 'critical' ? '🚨' : level === 'info' ? 'ℹ️' : '⚠️';
  const extra = Object.entries(fields).map(([k, v]) => `• ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('\n');
  try {
    await fetch(config.ops.alertWebhook, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ text: `${icon} *FIGLO ${config.env}* — ${text}${extra ? '\n' + extra : ''}` }),
    });
    return true;
  } catch (err) {
    log.error('ops_alert_delivery_failed', { err });
    return false;
  }
}

// ---------- Sentry (envelope API) ----------
let dsn = null;
try {
  if (config.ops.sentryDsn) {
    const u = new URL(config.ops.sentryDsn);
    dsn = { key: u.username, host: u.host, protocol: u.protocol, project: u.pathname.replace(/\//g, ''), raw: config.ops.sentryDsn };
  }
} catch { log.warn('sentry_dsn_invalid'); }

function frames(stack = '') {
  return stack.split('\n').slice(1, 30).map(l => {
    const m = l.match(/at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/);
    return m ? { function: m[1] || '<anonymous>', filename: m[2], lineno: +m[3], colno: +m[4], in_app: !m[2].includes('node_modules') && !m[2].startsWith('node:') } : null;
  }).filter(Boolean).reverse();
}

async function captureException(err, extra = {}) {
  const c = log.ctx();
  log.error('exception', { err, ...extra });
  if (!dsn) return;
  const eventId = crypto.randomUUID().replace(/-/g, '');
  const event = {
    event_id: eventId, timestamp: Date.now() / 1000, platform: extra.platform || 'node', level: 'error',
    environment: config.env, release: config.release, server_name: 'figlo-web',
    exception: { values: [{ type: err.name || 'Error', value: String(err.message || err), stacktrace: { frames: frames(err.stack) } }] },
    tags: { traceId: c.traceId, source: extra.source || 'server' },
    user: c.userId ? { id: c.userId } : undefined,
    request: c.path ? { url: config.appUrl + c.path, method: c.method } : undefined,
    extra,
  };
  const body = [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: dsn.raw }), JSON.stringify({ type: 'event' }), JSON.stringify(event)].join('\n');
  try {
    await fetch(`${dsn.protocol}//${dsn.host}/api/${dsn.project}/envelope/`, {
      method: 'POST', body, signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/x-sentry-envelope', 'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=figlo/1.0` },
    });
  } catch { /* never let error reporting break the request */ }
}

// ---------- rolling API health (5xx count + p95) ----------
const window = [];
function recordRequest(status, ms) {
  const now = Date.now();
  window.push([now, status, Math.round(ms)]);
  while (window.length && now - window[0][0] > 5 * 60e3) window.shift();
}
function apiHealth() {
  const ms = window.map(w => w[2]).sort((a, b) => a - b);
  const p = q => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(ms.length * q))] : 0);
  return { requests5m: window.length, errors5xx5m: window.filter(w => w[1] >= 500).length, p50: p(0.5), p95: p(0.95), p99: p(0.99) };
}
function checkApiHealth() {
  const h = apiHealth();
  if (h.errors5xx5m >= config.ops.slow5xxThreshold) alert('api-5xx', `${h.errors5xx5m} server errors in the last 5 minutes`, { level: 'critical', fields: h });
  if (h.requests5m >= 50 && h.p95 > config.ops.p95AlertMs) alert('api-p95', `API p95 latency is ${h.p95} ms (threshold ${config.ops.p95AlertMs} ms)`, { fields: h });
  return h;
}

module.exports = { alert, captureException, recordRequest, apiHealth, checkApiHealth };
