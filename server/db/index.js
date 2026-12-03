// PostgreSQL access: one pool, small query helpers and a transaction wrapper with deadlock/serialization retries.
'use strict';
const { Pool, types } = require('pg');
const config = require('../config');
const log = require('../lib/log');

types.setTypeParser(20, v => parseInt(v, 10));   // BIGINT (paise, counts) → number; safe far beyond any order value
types.setTypeParser(1700, v => parseFloat(v));    // NUMERIC → number

const pool = new Pool({
  connectionString: config.db.url,
  ssl: config.db.ssl ? { rejectUnauthorized: false } : undefined,
  max: config.db.poolMax,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000,
  application_name: 'figlo',
});
pool.on('error', err => log.error('pg_pool_error', { err }));

// A "handle" exposes q/one/all on either the pool or a transaction client so services work in both.
const handle = runner => ({
  raw: runner,
  q: (text, params) => runner.query(text, params),
  one: async (text, params) => (await runner.query(text, params)).rows[0] || null,
  all: async (text, params) => (await runner.query(text, params)).rows,
});

const db = handle(pool);
const RETRYABLE = new Set(['40001', '40P01']); // serialization_failure, deadlock_detected

async function tx(fn, { retries = 3, lockTimeoutMs = 5000 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    const h = handle(client);
    h.inTx = true;
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
      await client.query(`SET LOCAL statement_timeout = '20s'`);
      const result = await fn(h);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (RETRYABLE.has(err.code) && attempt < retries) {
        log.warn('tx_retry', { code: err.code, attempt });
        await new Promise(r => setTimeout(r, 20 * attempt + Math.random() * 30));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}

// Advisory lock so only one instance runs a scheduled task at a time.
async function withLock(key, fn) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [key]);
    if (!rows[0].ok) return { skipped: true };
    try { return await fn(); } finally { await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => {}); }
  } finally {
    client.release();
  }
}

module.exports = { pool, db, tx, withLock };
