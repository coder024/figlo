// Structured JSON logging with a per-request context (trace id, user, ip) carried through async calls.
'use strict';
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const ctx = () => als.getStore() || {};

function write(level, msg, fields = {}) {
  const c = ctx();
  const line = { t: new Date().toISOString(), level, msg, traceId: c.traceId, ...fields };
  if (fields.err instanceof Error) line.err = { message: fields.err.message, code: fields.err.code, stack: fields.err.stack };
  const out = JSON.stringify(line, (k, v) => (v === undefined ? undefined : v));
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(out + '\n');
}

module.exports = {
  als,
  ctx,
  run: (store, fn) => als.run(store, fn),
  debug: (m, f) => process.env.LOG_LEVEL === 'debug' && write('debug', m, f),
  info: (m, f) => write('info', m, f),
  warn: (m, f) => write('warn', m, f),
  error: (m, f) => write('error', m, f),
};
