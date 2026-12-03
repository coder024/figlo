// Refunds: reserved against the payment inside the business transaction, executed by the queue with Razorpay idempotency keys.
'use strict';
const { db, tx } = require('../db');
const queue = require('../lib/queue');
const razorpay = require('../providers/razorpay');
const { audit } = require('../lib/audit');
const { alert } = require('../lib/alerts');
const { notify, inr } = require('./notify');

/** Create a refund inside an open transaction. Throws if nothing (or not enough) is refundable. */
async function createRefund(h, { order, amountPaise, reason, returnId = null, by = 'system' }) {
  if (!(amountPaise > 0)) return null;
  const pay = await h.one(
    `SELECT * FROM payments WHERE order_id=$1 AND status IN ('CAPTURED','PARTIALLY_REFUNDED') AND amount_paise - refunded_paise > 0
     ORDER BY created_at LIMIT 1 FOR UPDATE`, [order.id]);
  if (!pay) return null;
  const amount = Math.min(amountPaise, pay.amount_paise - pay.refunded_paise);
  await h.q('UPDATE payments SET refunded_paise = refunded_paise + $2, updated_at=now() WHERE id=$1', [pay.id, amount]);
  const r = await h.one(
    `INSERT INTO refunds (order_id, payment_id, return_id, amount_paise, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [order.id, pay.id, returnId, amount, reason, by]);
  await h.q(`INSERT INTO order_events (order_id, kind, note, actor) VALUES ($1,'REFUND',$2,$3)`, [order.id, `Refund of ${inr(amount)} initiated (${reason})`, by]);
  await audit(h, { action: 'REFUND_CREATED', entityType: 'ORDER', entityId: order.id, after: { refundId: r.id, amount, reason, returnId } });
  await queue.enqueue(h, 'refund.process', { id: r.id }, { dedupKey: 'refund:' + r.id, maxAttempts: 8 });
  await notify(h, 'REFUND_INITIATED', order, { amount: inr(amount) }, { dedupRef: r.id });
  return r;
}

queue.register('refund.process', async ({ id }) => {
  const r = await db.one(`SELECT r.*, p.gateway, p.gateway_payment_id FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE r.id=$1`, [id]);
  if (!r || r.status !== 'PENDING') return;
  if (r.gateway !== 'RAZORPAY') return markProcessed({ refundId: r.id, gatewayRefundId: null, source: 'local' });
  const res = await razorpay.refund(r.gateway_payment_id, r.amount_paise, {
    idempotencyKey: 'figlo-refund-' + r.id, receipt: r.id.slice(0, 40), notes: { figlo_refund_id: r.id, figlo_order_id: r.order_id, reason: r.reason.slice(0, 200) },
  }); // GatewayError.nonRetryable (4xx) → dead-letter + ops alert; network/5xx → retried with the same idempotency key
  await db.q(`UPDATE refunds SET gateway_refund_id=$2, status='INITIATED', updated_at=now() WHERE id=$1 AND status='PENDING'`, [r.id, res.id]);
  if (res.status === 'processed') await markProcessed({ refundId: r.id, gatewayRefundId: res.id, source: 'api' });
});

queue.onDead(async (job, error) => {
  if (job.type !== 'refund.process') return;
  await failRefund({ refundId: job.payload.id, error });
});

async function markProcessed({ refundId, gatewayRefundId, source }) {
  return tx(async t => {
    const r = await t.one(
      refundId ? 'SELECT * FROM refunds WHERE id=$1 FOR UPDATE' : 'SELECT * FROM refunds WHERE gateway_refund_id=$1 FOR UPDATE',
      [refundId || gatewayRefundId]);
    if (!r || r.status === 'PROCESSED') return r;
    await t.q(`UPDATE refunds SET status='PROCESSED', gateway_refund_id=COALESCE(gateway_refund_id,$2), error=NULL, updated_at=now() WHERE id=$1`, [r.id, gatewayRefundId]);
    await t.q(`UPDATE payments SET status = CASE WHEN refunded_paise >= amount_paise THEN 'REFUNDED' ELSE 'PARTIALLY_REFUNDED' END, updated_at=now() WHERE id=$1`, [r.payment_id]);
    const order = await t.one('SELECT * FROM orders WHERE id=$1', [r.order_id]);
    await t.q(`INSERT INTO order_events (order_id, kind, note, actor) VALUES ($1,'REFUND',$2,$3)`, [order.id, `Refund of ${inr(r.amount_paise)} processed`, source]);
    if (r.return_id) {
      const ret = await t.one('SELECT status FROM returns WHERE id=$1', [r.return_id]);
      if (ret && ret.status === 'REFUND_INITIATED') await require('./returns').setReturnStatus(t, r.return_id, 'REFUNDED', { actor: source });
    }
    await notify(t, 'REFUND_PROCESSED', order, { amount: inr(r.amount_paise) }, { dedupRef: r.id });
    await audit(t, { actorType: source === 'webhook' ? 'WEBHOOK' : 'SYSTEM', action: 'REFUND_PROCESSED', entityType: 'REFUND', entityId: r.id, after: { gatewayRefundId } });
    return r;
  });
}

async function failRefund({ refundId, gatewayRefundId, error }) {
  return tx(async t => {
    const r = await t.one(refundId ? 'SELECT * FROM refunds WHERE id=$1 FOR UPDATE' : 'SELECT * FROM refunds WHERE gateway_refund_id=$1 FOR UPDATE', [refundId || gatewayRefundId]);
    if (!r || ['FAILED', 'PROCESSED'].includes(r.status)) return r;
    await t.q(`UPDATE refunds SET status='FAILED', error=$2, updated_at=now() WHERE id=$1`, [r.id, String(error || '').slice(0, 500)]);
    await t.q('UPDATE payments SET refunded_paise = GREATEST(0, refunded_paise - $2), updated_at=now() WHERE id=$1', [r.payment_id, r.amount_paise]);
    await t.q(`INSERT INTO order_events (order_id, kind, note, actor, public) VALUES ($1,'REFUND',$2,'system',FALSE)`, [r.order_id, `Refund ${r.id} failed: ${error}`]);
    await audit(t, { action: 'REFUND_FAILED', entityType: 'REFUND', entityId: r.id, after: { error } });
    alert('refund-failed-' + r.id, `Refund of ${inr(r.amount_paise)} FAILED and needs manual action`, { level: 'critical', fields: { refund: r.id, order: r.order_id, error } });
    return r;
  });
}

module.exports = { createRefund, markProcessed, failRefund };
