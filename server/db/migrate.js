// Applies server/db/migrations/*.sql in order, once each. Safe to run on every boot and from several instances.
'use strict';
const fs = require('fs');
const path = require('path');
const { pool } = require('./index');
const log = require('../lib/log');

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', ['figlo:migrate']);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    const dir = path.join(__dirname, 'migrations');
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = fs.readFileSync(path.join(dir, f), 'utf8');
      log.info('migration_apply', { file: f });
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${f} failed: ${err.message}`);
      }
    }
    return files.length;
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['figlo:migrate']).catch(() => {});
    client.release();
  }
}

module.exports = { migrate };

if (require.main === module) {
  migrate().then(() => { log.info('migrations_ok'); return pool.end(); }).catch(err => { log.error('migrations_failed', { err }); process.exit(1); });
}
