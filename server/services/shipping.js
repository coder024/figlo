// Logistics: shipment booking (Shiprocket or manual AWB), tracking events, order status derivation, customer updates.
'use strict';
const config = require('../config');
const { db, tx } = require('../db');
const queue = require('../lib/queue');
const log = require('../lib/log');
const sr = require('../providers/shiprocket');
const { audit } = require('../lib/audit');
const { alert } = require('../lib/alerts');
const { fail, V } = require('../lib/http');
const { notify } = require('./notify');
const { transition } = require('./orders');

const RANK = { CREATED: 0, AWB_ASSIGNED: 1, PICKUP_SCHEDULED: 2, PICKED_UP: 3, IN_TRANSIT: 4, UNDELIVERED: 5, OUT_FOR_DELIVERY: 6, RTO_INITIATED: 7, RTO_DELIVERED: 8, DELIVERED: 9, LOST: 9, CANCELLED: 10 };
const TERMINAL = new Set(['DELIVERED', 'RTO_DELIVERED', 'CANCELLED', 'LOST']);
const MOVING = new Set(['PICKED_UP', 'IN_TRANSIT', 'UNDELIVERED', 'OUT_FOR_DELIVERY', 'DELIVERED']);
const STATUS_TEXT = { CREATED: 'Preparing', AWB_ASSIGNED: 'Packed — courier assigned', PICKUP_SCHEDULED: 'Pickup scheduled', PICKED_UP: 'Picked up', IN_TRANSIT: 'In transit', UNDELIVERED: 'Delivery attempted', OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', RTO_INITIATED: 'Returning to seller', RTO_DELIVERED: 'Returned to seller', CANCELLED: 'Cancelled', LOST: 'Lost in transit' };
const RETURN_FROM_SHIPMENT = { PICKED_UP: 'PICKED_UP', IN_TRANSIT: 'PICKED_UP', OUT_FOR_DELIVERY: 'PICKED_UP', DELIVERED: 'RECEIVED' };

const warehouse = () => ({
  name: process.env.RETURN_WAREHOUSE_NAME || config.business.legalName, phone: process.env.RETURN_WAREHOUSE_PHONE || config.business.supportPhone,
  address: process.env.RETURN_WAREHOUSE_ADDRESS || config.business.address, city: process.env.RETURN_WAREHOUSE_CITY || '',
  state: process.env.RETURN_WAREHOUSE_STATE || config.business.state, pincode: process.env.RETURN_WAREHOUSE_PINCODE || '',
});

// ───────────── order status from shipments ─────────────
async function deriveOrderStatus(t, orderId, actor = 'logistics') {
  const order = await t.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
  if (!order || ['CANCELLED', 'PENDING_PAYMENT', 'EXPIRED', 'DELIVERED'].includes(order.status)) return order;
  const brands = (await t.all('SELECT DISTINCT brand_id FROM order_items WHERE order_id=$1 AND shippable', [orderId])).map(r => r.brand_id);
  if (!brands.length) return order;
  const ships = await t.all(`SELECT * FROM shipments WHERE order_id=$1 AND direction='FORWARD' AND status <> 'CANCELLED'`, [orderId]);
  const byBrand = new Map(ships.map(s => [s.brand_id, s]));
  const all = brands.map(b => byBrand.get(b));
  let next = 'CONFIRMED';
  if (all.every(s => s && (s.status === 'DELIVERED' || s.status === 'RTO_DELIVERED' || s.status === 'LOST')) && all.some(s => s.status === 'DELIVERED')) next = 'DELIVERED';
  else if (all.every(s => s && ['RTO_INITIATED', 'RTO_DELIVERED'].includes(s.status))) next = 'RTO';
  else if (all.every(s => s && (MOVING.has(s.status) || s.status.startsWith('RTO')))) next = 'SHIPPED';
  else if (all.some(s => s && (MOVING.has(s.status) || s.status.startsWith('RTO')))) next = 'PARTIALLY_SHIPPED';
  else if (all.some(Boolean)) next = 'PROCESSING';
  if (next === order.status) return order;
  // Only move forward (no PROCESSING → CONFIRMED flapping, no SHIPPED → PARTIALLY_SHIPPED unless a parcel went RTO).
  const order_rank = { CONFIRMED: 1, PROCESSING: 2, PARTIALLY_SHIPPED: 3, SHIPPED: 4, RTO: 5, DELIVERED: 6 };
  if (order_rank[next] < order_rank[order.status] && next !== 'RTO') return order;
  try { return await transition(t, order, next, { actor, note: next === 'DELIVERED' ? 'All parcels delivered' : null }); } catch (err) { log.warn('derive_status_skipped', { order: order.number, from: order.status, to: next, err: err.message }); return order; }
}

// ───────────── tracking events ─────────────
async function applyStatus(t, shipment, status, { raw = null, at = new Date(), location = null, remarks = null, edd = null, actor = 'logistics' } = {}) {
  const ev = await t.one(
    `INSERT INTO shipment_events (shipment_id, status, raw_status, location, remarks, event_at) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (shipment_id, raw_status, event_at) DO NOTHING RETURNING id`,
    [shipment.id, status || 'INFO', raw || status, location, remarks, at]);
  const s = await t.one('SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [shipment.id]);
  await t.q('UPDATE shipments SET last_event_at = GREATEST(COALESCE(last_event_at, $2), $2), edd = COALESCE($3, edd), updated_at=now() WHERE id=$1', [s.id, at, edd]);
  if (!ev || !status || status === s.status) return { changed: false, shipment: s };
  const forward = RANK[status] > RANK[s.status] || (status === 'OUT_FOR_DELIVERY' && s.status === 'UNDELIVERED') || (status.startsWith('RTO') && !TERMINAL.has(s.status));
  if (TERMINAL.has(s.status) || !forward) return { changed: false, shipment: s };
  const upd = await t.one(
    `UPDATE shipments SET status=$2, delivered_at = CASE WHEN $2='DELIVERED' THEN $3 ELSE delivered_at END, delay_flagged_at = NULL, error = NULL, updated_at=now()
     WHERE id=$1 RETURNING *`, [s.id, status, at]);
  await audit(t, { actorType: actor === 'shiprocket' ? 'WEBHOOK' : undefined, action: 'SHIPMENT_STATUS', entityType: 'SHIPMENT', entityId: s.id, before: { status: s.status }, after: { status, raw } });
  await afterChange(t, upd, s.status, at);
  return { changed: true, shipment: upd, prev: s.status };
}

async function afterChange(t, s, prev, at) {
  if (s.direction === 'RETURN') {
    const target = RETURN_FROM_SHIPMENT[s.status];
    if (target && s.return_id) {
      const { setReturnStatus } = require('./returns');
      await setReturnStatus(t, s.return_id, target, { actor: 'logistics', note: STATUS_TEXT[s.status] });
    }
    return;
  }
  const order = await deriveOrderStatus(t, s.order_id);
  const extra = { awb: s.awb, courier: s.courier };
  await t.q(`INSERT INTO order_events (order_id, kind, note, actor) VALUES ($1,'SHIPMENT',$2,'logistics')`, [s.order_id, `${STATUS_TEXT[s.status]}${s.awb ? ' · AWB ' + s.awb : ''}`]);
  if (['PICKED_UP', 'IN_TRANSIT'].includes(s.status) && RANK[prev] < RANK.PICKED_UP) await notify(t, 'ORDER_SHIPPED', order, extra, { dedupRef: s.id });
  if (s.status === 'OUT_FOR_DELIVERY') await notify(t, 'OUT_FOR_DELIVERY', order, extra, { dedupRef: `${s.id}:${new Date(at).toISOString().slice(0, 10)}` });
  if (s.status === 'DELIVERED') await notify(t, 'ORDER_DELIVERED', order, extra, { dedupRef: s.id });
  if (s.status === 'UNDELIVERED') alert('ndr-' + s.awb, `Delivery attempt failed (NDR) for ${order.number} · AWB ${s.awb}. Take action in Shiprocket → NDR.`, { everyMs: 6 * 3600e3 });
  if (s.status === 'RTO_INITIATED') alert('rto-' + s.awb, `RTO started for ${order.number} · AWB ${s.awb}. Customer could not be reached.`, { level: 'warn' });
  if (s.status === 'LOST') alert('lost-' + s.awb, `Shipment LOST for ${order.number} · AWB ${s.awb}. Raise a claim and refund/reship the customer.`, { level: 'critical' });
}

// ───────────── booking ─────────────
async function requestShipment(orderId, brandId, actor) {
  const o = await db.one('SELECT * FROM orders WHERE id=$1', [orderId]);
  if (!o) fail(404, 'Order not found');
  if (!['CONFIRMED', 'PROCESSING', 'PARTIALLY_SHIPPED'].includes(o.status)) fail(409, `Order is ${o.status}; it can't be shipped now`);
  const items = await db.one('SELECT count(*)::int AS n FROM order_items WHERE order_id=$1 AND brand_id=$2 AND shippable', [orderId, brandId]);
  if (!items.n) fail(400, 'This brand has no shippable items in the order');
  const active = await db.one(`SELECT id, status FROM shipments WHERE order_id=$1 AND brand_id=$2 AND direction='FORWARD' AND status <> 'CANCELLED'`, [orderId, brandId]);
  if (active && active.status !== 'CREATED') fail(409, 'A shipment already exists for this brand');
  if (!config.has.shiprocket) fail(400, 'Shiprocket is not configured. Enter the courier and AWB manually instead.', 'MANUAL_ONLY');
  await queue.enqueue(db, 'shipment.create', { orderId, brandId }, { dedupKey: `ship:${orderId}:${brandId}:${Date.now()}` });
  await audit(db, { action: 'SHIPMENT_REQUESTED', entityType: 'ORDER', entityId: orderId, after: { brandId, actor } });
  return { queued: true };
}

queue.register('shipment.create', async ({ orderId, brandId }) => {
  let s = await tx(async t => {
    const o = await t.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    if (!o || !['CONFIRMED', 'PROCESSING', 'PARTIALLY_SHIPPED'].includes(o.status)) return null;
    let sh = await t.one(`SELECT * FROM shipments WHERE order_id=$1 AND brand_id=$2 AND direction='FORWARD' AND status <> 'CANCELLED'`, [orderId, brandId]);
    if (!sh) {
      sh = await t.one(`INSERT INTO shipments (order_id, brand_id, provider) VALUES ($1,$2,'SHIPROCKET') RETURNING *`, [orderId, brandId]);
      await t.q(`INSERT INTO shipment_items (shipment_id, order_item_id, qty) SELECT $1, id, qty FROM order_items WHERE order_id=$2 AND brand_id=$3 AND shippable`, [sh.id, orderId, brandId]);
      await deriveOrderStatus(t, orderId);
    }
    return sh;
  });
  if (!s || s.provider !== 'SHIPROCKET') return;
  const order = await db.one('SELECT * FROM orders WHERE id=$1', [orderId]);
  const brand = await db.one('SELECT * FROM brands WHERE id=$1', [brandId]);
  const items = await db.all(`SELECT oi.*, v.weight_grams, p.hsn FROM order_items oi JOIN variants v ON v.id=oi.variant_id JOIN products p ON p.id=oi.product_id WHERE oi.order_id=$1 AND oi.brand_id=$2 AND oi.shippable ORDER BY oi.id`, [orderId, brandId]);
  try {
    if (!s.provider_shipment_id) {
      const r = await sr.createForwardOrder({ ref: `${order.number}-${brand.id}`, order, items, pickupLocation: brand.pickup_location });
      s = await db.one('UPDATE shipments SET provider_order_id=$2, provider_shipment_id=$3, awb=COALESCE($4,awb), courier=COALESCE($5,courier), updated_at=now() WHERE id=$1 RETURNING *', [s.id, r.providerOrderId, r.providerShipmentId, r.awb, r.courier]);
    }
    if (!s.awb) {
      const a = await sr.assignAwb(s.provider_shipment_id);
      s = await db.one('UPDATE shipments SET awb=$2, courier=$3, tracking_url=$4, updated_at=now() WHERE id=$1 RETURNING *', [s.id, a.awb, a.courier, sr.trackingUrl(a.awb)]);
    }
    if (s.status === 'CREATED') await tx(t => applyStatus(t, s, 'AWB_ASSIGNED', { raw: 'AWB ASSIGNED', actor: 'shiprocket' }));
    s = await db.one('SELECT * FROM shipments WHERE id=$1', [s.id]);
    if (s.status === 'AWB_ASSIGNED') {
      await sr.schedulePickup(s.provider_shipment_id);
      await tx(t => applyStatus(t, s, 'PICKUP_SCHEDULED', { raw: 'PICKUP SCHEDULED', actor: 'shiprocket' }));
    }
    if (!s.label_url) {
      const url = await sr.label(s.provider_shipment_id).catch(() => null);
      if (url) await db.q('UPDATE shipments SET label_url=$2 WHERE id=$1', [s.id, url]);
    }
  } catch (err) {
    await db.q('UPDATE shipments SET error=$2, updated_at=now() WHERE id=$1', [s.id, String(err.message).slice(0, 500)]);
    throw err;
  }
});

queue.register('shipment.cancel', async ({ shipmentId }) => {
  const s = await db.one('SELECT * FROM shipments WHERE id=$1', [shipmentId]);
  if (!s || s.provider !== 'SHIPROCKET' || !s.provider_order_id) return;
  await sr.cancelOrders([s.provider_order_id]);
});

async function manualShipment({ orderId, brandId, courier, awb, trackingUrl, actor }) {
  const cleanAwb = V.str(awb, 40).replace(/\s+/g, '');
  if (!cleanAwb) fail(400, 'AWB / tracking number is required');
  return tx(async t => {
    const o = await t.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    if (!o || !['CONFIRMED', 'PROCESSING', 'PARTIALLY_SHIPPED'].includes(o.status)) fail(409, 'Order cannot be shipped in its current status');
    let s = await t.one(`SELECT * FROM shipments WHERE order_id=$1 AND brand_id=$2 AND direction='FORWARD' AND status <> 'CANCELLED' FOR UPDATE`, [orderId, brandId]);
    if (s && s.provider === 'SHIPROCKET' && s.awb) fail(409, 'This brand’s parcel is already booked on Shiprocket');
    if (!s) {
      s = await t.one(`INSERT INTO shipments (order_id, brand_id, provider) VALUES ($1,$2,'MANUAL') RETURNING *`, [orderId, brandId]);
      await t.q(`INSERT INTO shipment_items (shipment_id, order_item_id, qty) SELECT $1, id, qty FROM order_items WHERE order_id=$2 AND brand_id=$3 AND shippable`, [s.id, orderId, brandId]);
    }
    s = await t.one(`UPDATE shipments SET provider='MANUAL', awb=$2, courier=$3, tracking_url=$4, updated_at=now() WHERE id=$1 RETURNING *`, [s.id, cleanAwb, V.str(courier, 60) || null, V.str(trackingUrl, 300) || null]);
    await applyStatus(t, s, 'AWB_ASSIGNED', { raw: 'AWB ASSIGNED (manual)', actor });
    return t.one('SELECT * FROM shipments WHERE id=$1', [s.id]);
  });
}

// Staff update for manual shipments (or to correct a stuck one).
async function setShipmentStatus({ shipmentId, status, note, actor }) {
  if (!RANK.hasOwnProperty(status)) fail(400, 'Unknown status');
  return tx(async t => {
    const s = await t.one('SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [shipmentId]);
    if (!s) fail(404, 'Shipment not found');
    const r = await applyStatus(t, s, status, { raw: `${status} (staff)`, remarks: V.str(note, 200) || null, actor, at: new Date() });
    if (!r.changed) fail(409, `Shipment is already ${s.status}; ${status} would not move it forward`);
    return r.shipment;
  });
}

// ───────────── webhooks & polling ─────────────
async function ingestTracking({ awb, current, at, scans = [], edd = null, actor = 'shiprocket' }) {
  const s = await db.one('SELECT * FROM shipments WHERE awb=$1', [awb]);
  if (!s) return { status: 'UNKNOWN_AWB' };
  return tx(async t => {
    const mapped = sr.mapStatus(current);
    const r = await applyStatus(t, s, mapped, { raw: String(current || '').slice(0, 120), at: at || new Date(), edd, actor });
    for (const sc of scans) {
      const label = sc['sr-status-label'] || sc.status || sc.activity;
      const when = sr.parseTime(sc.date);
      if (!when) continue;
      await t.q(`INSERT INTO shipment_events (shipment_id, status, raw_status, location, remarks, event_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [s.id, sr.mapStatus(label) || 'INFO', String(label || '').slice(0, 120), sc.location || null, (sc.activity || '').slice(0, 300) || null, when]);
    }
    return { status: r.changed ? 'UPDATED' : 'RECORDED', shipment: r.shipment.status };
  });
}

async function handleShiprocketWebhook(body) {
  const awb = V.str(body.awb, 40);
  if (!awb) return { status: 'NO_AWB' };
  return ingestTracking({ awb, current: body.current_status || body.shipment_status, at: sr.parseTime(body.current_timestamp) || new Date(), scans: Array.isArray(body.scans) ? body.scans : [], edd: sr.parseTime(body.etd) });
}

// Pull tracking for parcels whose webhooks went quiet.
async function pollStaleTracking() {
  if (!config.has.shiprocket) return 0;
  const rows = await db.all(`SELECT * FROM shipments WHERE provider='SHIPROCKET' AND awb IS NOT NULL AND status NOT IN ('DELIVERED','RTO_DELIVERED','CANCELLED','LOST','CREATED')
                             AND COALESCE(last_event_at, created_at) < now() - interval '12 hours' ORDER BY last_event_at NULLS FIRST LIMIT 40`);
  for (const s of rows) {
    try {
      const j = await sr.track(s.awb);
      const td = j.tracking_data || {};
      const acts = td.shipment_track_activities || [];
      const cur = (td.shipment_track && td.shipment_track[0] && td.shipment_track[0].current_status) || (acts[0] && (acts[0]['sr-status-label'] || acts[0].activity));
      await ingestTracking({ awb: s.awb, current: cur, at: acts[0] ? sr.parseTime(acts[0].date) : new Date(), scans: acts, edd: sr.parseTime(td.etd), actor: 'poll' });
    } catch (err) { log.warn('tracking_poll_failed', { awb: s.awb, err: err.message }); }
  }
  return rows.length;
}

module.exports = { RANK, STATUS_TEXT, deriveOrderStatus, applyStatus, requestShipment, manualShipment, setShipmentStatus, handleShiprocketWebhook, ingestTracking, pollStaleTracking, warehouse };
