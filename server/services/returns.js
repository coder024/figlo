// Returns (RMA): request → approve/reject → reverse pickup → received → QC → refund (+ restock).
'use strict';
const config = require('../config');
const { db, tx } = require('../db');
const queue = require('../lib/queue');
const sr = require('../providers/shiprocket');
const { audit } = require('../lib/audit');
const { alert } = require('../lib/alerts');
const { fail, V } = require('../lib/http');
const { notify, inr } = require('./notify');
const { createRefund } = require('./refunds');

const FLOW = {
  REQUESTED: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['PICKUP_SCHEDULED', 'PICKED_UP', 'RECEIVED', 'CANCELLED'],
  PICKUP_SCHEDULED: ['PICKED_UP', 'RECEIVED', 'CANCELLED'],
  PICKED_UP: ['RECEIVED'],
  RECEIVED: ['QC_PASSED', 'QC_FAILED'],
  QC_PASSED: ['REFUND_INITIATED', 'REFUNDED'],
  REFUND_INITIATED: ['REFUNDED'],
  QC_FAILED: [], REJECTED: [], REFUNDED: [], CANCELLED: [],
};
const LABEL = { REQUESTED: 'Requested', APPROVED: 'Approved — pickup being arranged', REJECTED: 'Not approved', PICKUP_SCHEDULED: 'Pickup scheduled', PICKED_UP: 'Picked up', RECEIVED: 'Received at our warehouse', QC_PASSED: 'Quality check passed', QC_FAILED: 'Quality check failed', REFUND_INITIATED: 'Refund initiated', REFUNDED: 'Refunded', CANCELLED: 'Cancelled' };
const REASONS = ['SIZE_TOO_SMALL', 'SIZE_TOO_LARGE', 'DAMAGED', 'DEFECTIVE', 'WRONG_ITEM', 'NOT_AS_DESCRIBED', 'CHANGED_MIND'];

async function setReturnStatus(t, returnId, to, { actor = 'system', note = null } = {}) {
  const r = await t.one('SELECT * FROM returns WHERE id=$1 FOR UPDATE', [returnId]);
  if (!r || r.status === to) return r;
  if (!(FLOW[r.status] || []).includes(to)) {
    if (to === 'PICKED_UP' && ['RECEIVED', 'QC_PASSED', 'QC_FAILED', 'REFUND_INITIATED', 'REFUNDED'].includes(r.status)) return r; // late scan
    fail(409, `Return ${r.number} can't go from ${r.status} to ${to}`);
  }
  const u = await t.one('UPDATE returns SET status=$2, updated_at=now(), decision_note=COALESCE($3, decision_note) WHERE id=$1 RETURNING *', [r.id, to, note]);
  await t.q(`INSERT INTO order_events (order_id, kind, note, actor) VALUES ($1,'RETURN',$2,$3)`, [r.order_id, `Return ${r.number}: ${LABEL[to]}${note ? ' — ' + note : ''}`, actor]);
  await audit(t, { action: 'RETURN_STATUS', entityType: 'RETURN', entityId: r.id, before: { status: r.status }, after: { status: to, note } });
  const order = await t.one('SELECT * FROM orders WHERE id=$1', [r.order_id]);
  if (!['QC_PASSED', 'REFUND_INITIATED', 'REFUNDED'].includes(to)) await notify(t, 'RETURN_UPDATE', order, { returnNumber: r.number, returnStatus: LABEL[to], returnNote: to === 'REJECTED' ? note : '' }, { dedupRef: `${r.id}:${to}` });
  return u;
}

async function returnable(t, order) {
  const items = await t.all(
    `SELECT oi.*, COALESCE((SELECT sum(ri.qty) FROM return_items ri JOIN returns r ON r.id=ri.return_id
        WHERE ri.order_item_id=oi.id AND r.status NOT IN ('REJECTED','CANCELLED','QC_FAILED','REFUNDED')),0)::int AS open_qty
     FROM order_items oi WHERE oi.order_id=$1 ORDER BY oi.id`, [order.id]);
  const windowEnds = order.delivered_at ? new Date(new Date(order.delivered_at).getTime() + config.commerce.returnWindowDays * 864e5) : null;
  return { windowEnds, items: items.map(i => ({ ...i, max: i.returnable && i.shippable ? Math.max(0, i.qty - i.returned_qty - i.open_qty) : 0 })) };
}

async function requestReturn(user, number, body) {
  const reason = REASONS.includes(body.reason) ? body.reason : null;
  if (!reason) fail(400, 'Please choose a reason for the return');
  const want = (Array.isArray(body.items) ? body.items : []).map(x => ({ id: V.int(x.id, 1, 1e12), qty: V.int(x.qty, 1, 10) })).filter(x => x.id && x.qty);
  if (!want.length) fail(400, 'Choose at least one item to return');
  return tx(async t => {
    const o = await t.one('SELECT * FROM orders WHERE number=$1 AND user_id=$2 FOR UPDATE', [number, user.id]);
    if (!o) fail(404, 'Order not found');
    if (o.status !== 'DELIVERED') fail(409, 'Returns open once your order is delivered');
    const { windowEnds, items } = await returnable(t, o);
    if (!windowEnds || windowEnds < new Date()) fail(409, `The ${config.commerce.returnWindowDays}-day return window for this order has closed`);
    let refund = 0;
    const lines = [];
    for (const w of want) {
      const it = items.find(i => i.id === w.id);
      if (!it) fail(400, 'Item not in this order');
      if (!it.returnable) fail(409, `${it.name} can't be returned (hygiene / final sale). Contact us if it arrived damaged.`);
      if (w.qty > it.max) fail(409, `You can return at most ${it.max} of ${it.name}`);
      const amt = Math.floor((it.line_paise - it.discount_paise) * w.qty / it.qty);
      refund += amt;
      lines.push({ it, qty: w.qty, amt });
    }
    const seq = await t.one(`SELECT nextval('return_seq') AS n`);
    const r = await t.one(`INSERT INTO returns (number, order_id, user_id, reason, notes, refund_paise) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      ['RT-' + seq.n, o.id, user.id, reason, V.str(body.notes, 600) || null, refund]);
    for (const l of lines) await t.q('INSERT INTO return_items (return_id, order_item_id, qty, refund_paise) VALUES ($1,$2,$3,$4)', [r.id, l.it.id, l.qty, l.amt]);
    await t.q(`INSERT INTO order_events (order_id, kind, note, actor) VALUES ($1,'RETURN',$2,$3)`, [o.id, `Return ${r.number} requested (${reason.replace(/_/g, ' ').toLowerCase()}) — refund ${inr(refund)}`, user.id]);
    await audit(t, { action: 'RETURN_REQUESTED', entityType: 'RETURN', entityId: r.id, after: { number: r.number, refund, items: lines.map(l => [l.it.id, l.qty]) } });
    await notify(t, 'RETURN_UPDATE', o, { returnNumber: r.number, returnStatus: LABEL.REQUESTED }, { dedupRef: `${r.id}:REQUESTED` });
    return r;
  });
}

async function cancelReturn(user, returnNumber) {
  return tx(async t => {
    const r = await t.one('SELECT * FROM returns WHERE number=$1 AND user_id=$2 FOR UPDATE', [returnNumber, user.id]);
    if (!r) fail(404, 'Return not found');
    if (!['REQUESTED', 'APPROVED'].includes(r.status)) fail(409, 'This return is already on its way and can’t be cancelled');
    return setReturnStatus(t, r.id, 'CANCELLED', { actor: user.id });
  });
}

// ───────────── staff actions ─────────────
async function decide(returnId, { approve, note, actor }) {
  const r = await tx(t => setReturnStatus(t, returnId, approve ? 'APPROVED' : 'REJECTED', { actor, note: V.str(note, 300) || null }));
  if (approve && config.has.shiprocket) await queue.enqueue(db, 'return.pickup', { returnId }, { dedupKey: 'return-pickup:' + returnId });
  return r;
}

queue.register('return.pickup', async ({ returnId }) => {
  const r = await db.one('SELECT * FROM returns WHERE id=$1', [returnId]);
  if (!r || r.status !== 'APPROVED') return;
  const order = await db.one('SELECT * FROM orders WHERE id=$1', [r.order_id]);
  const items = await db.all(`SELECT oi.*, ri.qty, v.weight_grams FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id JOIN variants v ON v.id=oi.variant_id WHERE ri.return_id=$1`, [r.id]);
  const wh = require('./shipping').warehouse();
  if (!wh.address || !wh.pincode) throw new queue.NonRetryable('Set RETURN_WAREHOUSE_* environment variables before booking return pickups');
  let s = await db.one(`SELECT * FROM shipments WHERE return_id=$1 AND status <> 'CANCELLED'`, [r.id]);
  if (!s) s = await db.one(`INSERT INTO shipments (order_id, brand_id, direction, return_id, provider) VALUES ($1,$2,'RETURN',$3,'SHIPROCKET') RETURNING *`, [order.id, items[0].brand_id, r.id]);
  if (!s.provider_shipment_id) {
    const x = await sr.createReturnOrder({ ref: r.number, order, items, warehouse: wh });
    s = await db.one('UPDATE shipments SET provider_order_id=$2, provider_shipment_id=$3 WHERE id=$1 RETURNING *', [s.id, x.providerOrderId, x.providerShipmentId]);
  }
  if (!s.awb) {
    const a = await sr.assignAwb(s.provider_shipment_id, { isReturn: true });
    await db.q(`UPDATE shipments SET awb=$2, courier=$3, tracking_url=$4, status='AWB_ASSIGNED', updated_at=now() WHERE id=$1`, [s.id, a.awb, a.courier, sr.trackingUrl(a.awb)]);
  }
  await tx(t => setReturnStatus(t, r.id, 'PICKUP_SCHEDULED', { actor: 'shiprocket' }));
});

async function markReceived(returnId, actor) { return tx(t => setReturnStatus(t, returnId, 'RECEIVED', { actor })); }

/** QC result. Pass → restock (optional) + refund. Fail → customer is told; ops ships the item back. */
async function qc(returnId, { pass, restock = true, note, actor }) {
  return tx(async t => {
    const r = await t.one('SELECT * FROM returns WHERE id=$1 FOR UPDATE', [returnId]);
    if (!r) fail(404, 'Return not found');
    if (r.status !== 'RECEIVED') fail(409, 'Mark the parcel as received before QC');
    if (!pass) return setReturnStatus(t, r.id, 'QC_FAILED', { actor, note: V.str(note, 300) || 'Item did not pass our quality check' });
    const lines = await t.all(`SELECT ri.*, oi.variant_id, oi.qty AS ordered, v.track_inventory FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id JOIN variants v ON v.id=oi.variant_id WHERE ri.return_id=$1 ORDER BY oi.variant_id`, [r.id]);
    for (const l of lines) {
      await t.q('UPDATE order_items SET returned_qty = returned_qty + $2 WHERE id=$1', [l.order_item_id, l.qty]);
      if (restock && l.track_inventory) {
        await t.q('UPDATE inventory SET on_hand = on_hand + $2, updated_at=now() WHERE variant_id=$1', [l.variant_id, l.qty]);
        await t.q(`INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, ref, actor) VALUES ($1,$2,'RETURN_RESTOCK',$3,$4)`, [l.variant_id, l.qty, r.number, actor]);
      }
    }
    await t.q('UPDATE returns SET restock=$2 WHERE id=$1', [r.id, !!restock]);
    await setReturnStatus(t, r.id, 'QC_PASSED', { actor, note: V.str(note, 300) || null });
    const order = await t.one('SELECT * FROM orders WHERE id=$1', [r.order_id]);
    const refund = await createRefund(t, { order, amountPaise: r.refund_paise, reason: `Return ${r.number}`, returnId: r.id, by: actor });
    if (refund) return setReturnStatus(t, r.id, 'REFUND_INITIATED', { actor });
    alert('return-no-payment-' + r.id, `Return ${r.number} passed QC but no refundable payment was found — refund manually`, { level: 'critical' });
    return setReturnStatus(t, r.id, 'REFUNDED', { actor, note: 'No online payment to refund' });
  });
}

module.exports = { REASONS, LABEL, setReturnStatus, returnable, requestReturn, cancelReturn, decide, markReceived, qc };
