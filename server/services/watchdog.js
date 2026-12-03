// Zero-gap watchdog: finds orders, parcels, returns, refunds and messages that are stuck, tells ops, and keeps customers informed.
'use strict';
const config = require('../config');
const { db, tx, withLock } = require('../db');
const log = require('../lib/log');
const queue = require('../lib/queue');
const { alert, checkApiHealth } = require('../lib/alerts');
const { audit } = require('../lib/audit');
const { notify } = require('./notify');
const orders = require('./orders');
const shipping = require('./shipping');

async function slaSweep() {
  const out = { dispatchBreaches: 0, transitDelays: 0, returnsStuck: 0, refundsStuck: 0 };

  // 1. Paid orders not handed to a courier within the brand's dispatch SLA.
  const late = await db.all(
    `SELECT o.id, o.number, o.confirmed_at, b.name AS brand, b.sla_dispatch_hours
     FROM orders o JOIN order_items oi ON oi.order_id=o.id AND oi.shippable JOIN brands b ON b.id=oi.brand_id
     WHERE o.status IN ('CONFIRMED','PROCESSING','PARTIALLY_SHIPPED') AND o.sla_breached_at IS NULL
       AND o.confirmed_at < now() - (b.sla_dispatch_hours * interval '1 hour')
       AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id=o.id AND s.brand_id=b.id AND s.direction='FORWARD'
                       AND s.status IN ('PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','UNDELIVERED','RTO_INITIATED','RTO_DELIVERED'))
     GROUP BY o.id, o.number, o.confirmed_at, b.name, b.sla_dispatch_hours LIMIT 100`);
  for (const r of late) {
    const flagged = await tx(async t => {
      const o = await t.one('UPDATE orders SET sla_breached_at=now() WHERE id=$1 AND sla_breached_at IS NULL RETURNING *', [r.id]);
      if (!o) return false;
      await t.q(`INSERT INTO order_events (order_id, kind, note, actor, public) VALUES ($1,'NOTE',$2,'cron',FALSE)`, [o.id, `Dispatch SLA (${r.sla_dispatch_hours}h) missed by ${r.brand}`]);
      await audit(t, { actorType: 'CRON', actorId: 'watchdog', action: 'ORDER_DISPATCH_SLA_BREACH', entityType: 'ORDER', entityId: o.id, after: { brand: r.brand, hours: r.sla_dispatch_hours } });
      await notify(t, 'DELIVERY_DELAYED', o, {}, { dedupRef: 'dispatch' });
      return true;
    });
    if (flagged) { out.dispatchBreaches++; alert('sla-dispatch-' + r.id, `${r.number}: ${r.brand} has not dispatched within ${r.sla_dispatch_hours}h`, { level: 'warn', everyMs: 864e5 }); }
  }

  // 2. Parcels with no courier scan for 48h, or past the promised delivery date.
  const stale = await db.all(
    `SELECT s.*, o.number FROM shipments s JOIN orders o ON o.id=s.order_id
     WHERE s.direction='FORWARD' AND s.status IN ('PICKUP_SCHEDULED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','UNDELIVERED') AND s.delay_flagged_at IS NULL
       AND (COALESCE(s.last_event_at, s.created_at) < now() - interval '48 hours' OR (s.edd IS NOT NULL AND s.edd < now() - interval '6 hours'))
     LIMIT 100`);
  for (const s of stale) {
    const ok = await tx(async t => {
      const u = await t.one('UPDATE shipments SET delay_flagged_at=now() WHERE id=$1 AND delay_flagged_at IS NULL RETURNING id', [s.id]);
      if (!u) return false;
      const o = await t.one('SELECT * FROM orders WHERE id=$1', [s.order_id]);
      await t.q(`INSERT INTO order_events (order_id, kind, note, actor, public) VALUES ($1,'NOTE',$2,'cron',FALSE)`, [o.id, `Parcel ${s.awb || s.id} stalled (${s.status})`]);
      await audit(t, { actorType: 'CRON', actorId: 'watchdog', action: 'SHIPMENT_DELAY_FLAGGED', entityType: 'SHIPMENT', entityId: s.id, after: { status: s.status, lastEvent: s.last_event_at, edd: s.edd } });
      await notify(t, 'DELIVERY_DELAYED', o, { awb: s.awb }, { dedupRef: 'transit:' + s.id });
      return true;
    });
    if (ok) { out.transitDelays++; alert('sla-transit-' + s.id, `${s.number}: parcel ${s.awb || ''} (${s.courier || s.provider}) has had no scan for 48h or is past its EDD`, { everyMs: 864e5 }); }
  }

  // 3. Approved returns with no pickup after 72h.
  const rs = await db.all(`SELECT id, number FROM returns WHERE status IN ('APPROVED','PICKUP_SCHEDULED') AND updated_at < now() - interval '72 hours' AND pickup_flagged_at IS NULL LIMIT 50`);
  for (const r of rs) {
    await db.q('UPDATE returns SET pickup_flagged_at=now() WHERE id=$1', [r.id]);
    out.returnsStuck++;
    alert('return-pickup-' + r.id, `Return ${r.number}: no reverse pickup after 72h`, { everyMs: 864e5 });
  }

  // 4. Refunds not confirmed by the gateway after 7 days.
  const rf = await db.all(`SELECT r.id, r.amount_paise, o.number FROM refunds r JOIN orders o ON o.id=r.order_id WHERE r.status IN ('PENDING','INITIATED') AND r.created_at < now() - interval '7 days' LIMIT 50`);
  for (const r of rf) { out.refundsStuck++; alert('refund-stuck-' + r.id, `${r.number}: refund ${r.id} still not processed after 7 days`, { level: 'critical', everyMs: 864e5 }); }

  // 5. Webhooks we could not process in the last hour.
  const wh = await db.one(`SELECT count(*)::int AS n FROM webhook_events WHERE status IN ('FAILED','REJECTED') AND received_at > now() - interval '1 hour'`);
  if (wh.n) alert('webhooks-failing', `${wh.n} webhook(s) failed or were rejected in the last hour — check Admin → System`, { level: 'warn', everyMs: 3600e3 });

  // 6. Low stock digest.
  const low = await db.all(`SELECT p.name, v.size, i.on_hand - i.reserved AS available FROM inventory i JOIN variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id
                            WHERE v.track_inventory AND v.is_active AND p.is_active AND i.on_hand - i.reserved <= i.low_stock_threshold ORDER BY available LIMIT 30`);
  if (low.length) alert('low-stock', `${low.length} variant(s) at or below their low-stock level`, { level: 'info', everyMs: 864e5, fields: { items: low.map(l => `${l.name}${l.size ? ' ' + l.size : ''}: ${l.available}`).join(', ') } });

  return out;
}

async function cleanup() {
  const a = await db.q(`DELETE FROM jobs WHERE status='DONE' AND updated_at < now() - interval '14 days'`);
  const b = await db.q(`DELETE FROM sessions WHERE (revoked_at IS NOT NULL OR expires_at < now()) AND created_at < now() - interval '60 days'`);
  const c = await db.q(`DELETE FROM otp_challenges WHERE expires_at < now() - interval '1 day'`);
  const d = await db.q(`DELETE FROM carts WHERE owner LIKE 'g:%' AND updated_at < now() - interval '60 days'`);
  return { jobs: a.rowCount, sessions: b.rowCount, otps: c.rowCount, guestCarts: d.rowCount };
}

// ───────────── scheduler (single runner across instances via advisory locks) ─────────────
const TASKS = [
  { name: 'expire-holds', everyMs: 60e3, fn: orders.expireHolds },
  { name: 'reconcile-payments', everyMs: 5 * 60e3, fn: orders.reconcilePayments },
  { name: 'sla-watchdog', everyMs: 15 * 60e3, fn: slaSweep },
  { name: 'poll-tracking', everyMs: 60 * 60e3, fn: shipping.pollStaleTracking },
  { name: 'recover-jobs', everyMs: 5 * 60e3, fn: queue.recoverStale },
  { name: 'api-health', everyMs: 60e3, fn: async () => checkApiHealth() },
  { name: 'tickets', everyMs: 30 * 60e3, fn: () => require('./tickets').sweep() },
  { name: 'cleanup', everyMs: 24 * 3600e3, fn: cleanup },
];
const lastRun = {};
const timers = [];

async function runTask(t) {
  const started = Date.now();
  try {
    const r = await withLock('figlo:task:' + t.name, () => log.run({ traceId: 'cron-' + t.name }, t.fn));
    lastRun[t.name] = { at: new Date().toISOString(), ms: Date.now() - started, ok: true, result: r };
  } catch (err) {
    lastRun[t.name] = { at: new Date().toISOString(), ms: Date.now() - started, ok: false, error: err.message };
    log.error('task_failed', { task: t.name, err });
    alert('task-' + t.name, `Scheduled task ${t.name} failed: ${err.message}`, { level: 'critical', everyMs: 30 * 60e3 });
  }
}

function startScheduler() {
  for (const t of TASKS) {
    const jitter = Math.floor(Math.random() * 5000);
    timers.push(setTimeout(function loop() { runTask(t).finally(() => timers.push(setTimeout(loop, t.everyMs))); }, jitter + (t.name === 'cleanup' ? 60e3 : 3000)));
  }
  log.info('scheduler_started', { tasks: TASKS.map(t => t.name) });
}
const stopScheduler = () => timers.forEach(clearTimeout);

module.exports = { slaSweep, cleanup, startScheduler, stopScheduler, lastRun, TASKS, runTask };
