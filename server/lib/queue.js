// Durable job queue on PostgreSQL (transactional outbox).
// enqueue() inside the same transaction as the business change → the job exists if and only if the change committed.
// Workers claim jobs with FOR UPDATE SKIP LOCKED, retry with exponential backoff + jitter, and dead-letter after max attempts.
'use strict';
const os = require('os');
const { db, tx } = require('../db');
const log = require('./log');
const { alert, captureException } = require('./alerts');

class NonRetryable extends Error {
  constructor(message) { super(message); this.name = 'NonRetryable'; this.nonRetryable = true; }
}

const handlers = new Map();
const deadHooks = [];
const register = (type, fn) => handlers.set(type, fn);
const onDead = fn => deadHooks.push(fn);
const WORKER_ID = `${os.hostname()}:${process.pid}`;

async function enqueue(h, type, payload = {}, { dedupKey = null, runAt = null, maxAttempts = 6 } = {}) {
  const row = await h.one(
    `INSERT INTO jobs (type, payload, dedup_key, run_at, max_attempts) VALUES ($1,$2,$3,COALESCE($4::timestamptz, now()),$5)
     ON CONFLICT (dedup_key) DO NOTHING RETURNING id`,
    [type, JSON.stringify(payload), dedupKey, runAt, maxAttempts]);
  return row ? row.id : null;
}

const BASE_BACKOFF = +process.env.QUEUE_BACKOFF_MS || 15e3;
const backoffMs = attempt => Math.min(6 * 3600e3, BASE_BACKOFF * 2 ** (attempt - 1)) * (0.8 + Math.random() * 0.4); // 15s, 30s, 1m, 2m, 4m… ±20%

async function claim(limit) {
  return tx(async t => t.all(
    `UPDATE jobs SET status='RUNNING', attempts=attempts+1, locked_at=now(), locked_by=$2, updated_at=now()
     WHERE id IN (SELECT id FROM jobs WHERE status='QUEUED' AND run_at <= now() ORDER BY run_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING *`, [limit, WORKER_ID]));
}

async function runJob(job) {
  const fn = handlers.get(job.type);
  try {
    if (!fn) throw new NonRetryable(`No handler for job type ${job.type}`);
    await log.run({ traceId: `job-${job.id}`, job: job.type }, () => fn(job.payload, job));
    await db.q(`UPDATE jobs SET status='DONE', locked_at=NULL, last_error=NULL, updated_at=now() WHERE id=$1`, [job.id]);
  } catch (err) {
    const dead = err.nonRetryable || job.attempts >= job.max_attempts;
    const msg = String(err.message || err).slice(0, 1000);
    if (dead) {
      await db.q(`UPDATE jobs SET status='DEAD', locked_at=NULL, last_error=$2, updated_at=now() WHERE id=$1`, [job.id, msg]);
      log.error('job_dead', { id: job.id, type: job.type, attempts: job.attempts, error: msg });
      for (const hook of deadHooks) await Promise.resolve(hook(job, msg)).catch(e => log.error('dead_hook_failed', { err: e }));
      if (!err.nonRetryable) captureException(err, { job: job.type, jobId: job.id, source: 'worker' });
      // Permanent provider rejections (bad number, template issue) are warnings; exhausted retries mean an outage → critical.
      alert(`job-dead-${job.type}`, `Job *${job.type}* #${job.id} moved to dead-letter after ${job.attempts} attempt(s)`, { level: err.nonRetryable ? 'warn' : 'critical', everyMs: 60e3, fields: { error: msg.slice(0, 300), payload: job.payload } });
    } else {
      const delay = Math.round(backoffMs(job.attempts));
      await db.q(`UPDATE jobs SET status='QUEUED', locked_at=NULL, last_error=$2, run_at=now() + ($3::int * interval '1 millisecond'), updated_at=now() WHERE id=$1`, [job.id, msg, delay]);
      log.warn('job_retry', { id: job.id, type: job.type, attempt: job.attempts, inMs: delay, error: msg });
    }
  }
}

// Process everything due right now (used by the worker loop and by tests).
async function drain({ limit = 20, maxRounds = 50 } = {}) {
  let total = 0;
  for (let i = 0; i < maxRounds; i++) {
    const jobs = await claim(limit);
    if (!jobs.length) break;
    await Promise.all(jobs.map(runJob));
    total += jobs.length;
  }
  return total;
}

// Jobs stuck in RUNNING (process crashed mid-job) go back to the queue.
async function recoverStale() {
  const r = await db.q(`UPDATE jobs SET status='QUEUED', locked_at=NULL, last_error=COALESCE(last_error,'') || ' [recovered after crash]', updated_at=now()
                        WHERE status='RUNNING' AND locked_at < now() - interval '10 minutes'`);
  if (r.rowCount) log.warn('jobs_recovered', { count: r.rowCount });
  return r.rowCount;
}

async function replay(jobId) {
  const r = await db.q(`UPDATE jobs SET status='QUEUED', attempts=0, run_at=now(), last_error=NULL, updated_at=now() WHERE id=$1 AND status='DEAD' RETURNING id`, [jobId]);
  return r.rowCount > 0;
}

let timer = null;
let stopping = false;
function start({ intervalMs = 1000, concurrency = 10 } = {}) {
  stopping = false;
  const tick = async () => {
    if (stopping) return;
    try { await drain({ limit: concurrency, maxRounds: 5 }); } catch (err) { log.error('worker_tick_failed', { err }); }
    if (!stopping) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, 200);
  log.info('worker_started', { worker: WORKER_ID });
}
function stop() { stopping = true; clearTimeout(timer); }

module.exports = { enqueue, register, onDead, drain, start, stop, recoverStale, replay, NonRetryable, backoffMs };
