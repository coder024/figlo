// Read models for the customer's order pages, the public tracking page and invoices.
'use strict';
const config = require('../config');
const { db } = require('../db');
const { fail } = require('../lib/http');
const { STATUS_TEXT } = require('./shipping');
const { returnable, LABEL: RETURN_LABEL, REASONS } = require('./returns');

const rupees = p => Math.round(p) / 100;
const nice = (raw, st) => (!raw || /\((staff|manual)\)$/.test(raw) || /^[A-Z_]+$/.test(raw) ? (STATUS_TEXT[st] || raw) : raw);
const ORDER_TEXT = { PENDING_PAYMENT: 'Awaiting payment', EXPIRED: 'Payment not completed', CONFIRMED: 'Confirmed', PROCESSING: 'Being packed', PARTIALLY_SHIPPED: 'Partly shipped', SHIPPED: 'Shipped', DELIVERED: 'Delivered', RTO: 'Returning to seller', CANCELLED: 'Cancelled' };

function orderSummary(o, items) {
  return {
    id: o.number, number: o.number, status: o.status, statusText: ORDER_TEXT[o.status], at: o.placed_at, total: rupees(o.total_paise),
    subtotal: rupees(o.subtotal_paise), discount: rupees(o.discount_paise), shipping: rupees(o.shipping_paise), coupon: o.coupon, mode: o.payment_mode === 'DEMO' ? 'demo' : undefined,
    lines: (items || []).map(i => ({ id: i.id, type: i.kind, pid: i.product_id, name: i.name, size: i.size, qty: i.qty, price: rupees(i.unit_paise), line: rupees(i.line_paise), img: i.img, returnedQty: i.returned_qty })),
  };
}

async function listOrders(userId, limit = 50) {
  const orders = await db.all(`SELECT * FROM orders WHERE user_id=$1 AND status <> 'EXPIRED' ORDER BY placed_at DESC LIMIT $2`, [userId, limit]);
  if (!orders.length) return [];
  const items = await db.all('SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id', [orders.map(o => o.id)]);
  return orders.map(o => orderSummary(o, items.filter(i => i.order_id === o.id)));
}

async function orderDetail(userId, number) {
  const o = await db.one('SELECT * FROM orders WHERE number=$1 AND user_id=$2', [number, userId]);
  if (!o) fail(404, 'Order not found');
  const [items, events, ships, rets, refunds] = await Promise.all([
    db.all('SELECT * FROM order_items WHERE order_id=$1 ORDER BY id', [o.id]),
    db.all('SELECT to_status, kind, note, created_at FROM order_events WHERE order_id=$1 AND public ORDER BY created_at, id', [o.id]),
    db.all(`SELECT s.*, (SELECT json_agg(json_build_object('status', e.status, 'raw', e.raw_status, 'location', e.location, 'at', e.event_at) ORDER BY e.event_at DESC)
            FROM shipment_events e WHERE e.shipment_id=s.id) AS events FROM shipments s WHERE s.order_id=$1 AND s.status <> 'CANCELLED' ORDER BY s.created_at`, [o.id]),
    db.all(`SELECT r.*, (SELECT json_agg(json_build_object('itemId', ri.order_item_id, 'qty', ri.qty)) FROM return_items ri WHERE ri.return_id=r.id) AS items FROM returns r WHERE r.order_id=$1 ORDER BY r.created_at`, [o.id]),
    db.all('SELECT amount_paise, status, reason, created_at FROM refunds WHERE order_id=$1 ORDER BY created_at', [o.id]),
  ]);
  const shippedBrands = new Set(ships.filter(s => s.direction === 'FORWARD' && !['CREATED', 'AWB_ASSIGNED', 'PICKUP_SCHEDULED'].includes(s.status)).map(s => s.brand_id));
  const canCancel = ['PENDING_PAYMENT', 'CONFIRMED', 'PROCESSING'].includes(o.status) && !shippedBrands.size && !items.some(i => i.kind === 'event' || i.kind === 'service');
  let ret = { open: false };
  if (o.status === 'DELIVERED') {
    const r = await returnable(db, o);
    ret = { open: r.windowEnds > new Date() && r.items.some(i => i.max > 0), windowEnds: r.windowEnds, items: r.items.filter(i => i.max > 0).map(i => ({ id: i.id, name: i.name, size: i.size, max: i.max })), reasons: REASONS };
  }
  return {
    ...orderSummary(o, items),
    address: o.address, email: o.email, phone: o.phone,
    canPay: o.status === 'PENDING_PAYMENT' && new Date(o.hold_expires_at) > new Date(), holdExpiresAt: o.hold_expires_at,
    canCancel, returns: ret,
    timeline: events.map(e => ({ status: e.to_status, kind: e.kind, note: e.note, at: e.created_at })),
    shipments: ships.filter(s => s.direction === 'FORWARD').map(s => ({ status: s.status, statusText: STATUS_TEXT[s.status], courier: s.courier, awb: s.awb, trackUrl: s.awb ? `/track/${encodeURIComponent(s.awb)}` : null, externalTrackUrl: s.tracking_url, edd: s.edd, deliveredAt: s.delivered_at, events: (s.events || []).slice(0, 30).map(e => ({ ...e, raw: nice(e.raw, e.status) })), items: items.filter(i => i.brand_id === s.brand_id && i.shippable).map(i => i.name) })),
    returnRequests: rets.map(r => ({ number: r.number, status: r.status, statusText: RETURN_LABEL[r.status], reason: r.reason, refund: rupees(r.refund_paise), at: r.created_at, note: r.decision_note, items: r.items || [], canCancel: ['REQUESTED', 'APPROVED'].includes(r.status) })),
    refunds: refunds.map(r => ({ amount: rupees(r.amount_paise), status: r.status, reason: r.reason, at: r.created_at })),
  };
}

// Public tracking: no names, addresses or amounts — only the parcel's journey.
async function publicTracking(awb) {
  const s = await db.one(`SELECT s.status, s.courier, s.awb, s.edd, s.delivered_at, s.tracking_url, o.number FROM shipments s JOIN orders o ON o.id=s.order_id WHERE s.awb=$1`, [awb]);
  if (!s) fail(404, 'We could not find that tracking number');
  const events = await db.all(`SELECT e.status, e.raw_status, e.location, e.event_at FROM shipment_events e JOIN shipments s ON s.id=e.shipment_id WHERE s.awb=$1 ORDER BY e.event_at DESC LIMIT 60`, [awb]);
  return { awb: s.awb, courier: s.courier, status: s.status, statusText: STATUS_TEXT[s.status], edd: s.edd, deliveredAt: s.delivered_at, externalUrl: s.tracking_url, order: s.number.replace(/\d(?=\d{2})/g, '•'),
    events: events.map(e => ({ status: STATUS_TEXT[e.status] || e.raw_status, raw: nice(e.raw_status, e.status), location: e.location, at: e.event_at })) };
}

// Printable receipt / tax invoice (HTML; customers print or save as PDF).
async function invoiceHtml(userId, number, staff = false) {
  const o = await db.one(staff ? 'SELECT * FROM orders WHERE number=$1' : 'SELECT * FROM orders WHERE number=$1 AND user_id=$2', staff ? [number] : [number, userId]);
  if (!o || ['PENDING_PAYMENT', 'EXPIRED'].includes(o.status)) fail(404, 'Invoice not available');
  const items = await db.all('SELECT oi.*, p.hsn, p.gst_rate FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE order_id=$1 ORDER BY oi.id', [o.id]);
  const b = config.business, a = o.address || {};
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = p => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const rows = items.map(i => {
    const net = i.line_paise - i.discount_paise, rate = +i.gst_rate || 0, taxable = Math.round(net * 100 / (100 + rate));
    return `<tr><td>${esc(i.name)}${i.size ? ' · ' + esc(i.size) : ''}<br><small>${esc(i.sku)}${i.hsn ? ' · HSN ' + esc(i.hsn) : ''}</small></td><td>${i.qty}</td><td>${money(i.unit_paise)}</td><td>${i.discount_paise ? '−' + money(i.discount_paise) : '—'}</td><td>${money(taxable)}</td><td>${rate}%<br><small>${money(net - taxable)}</small></td><td>${money(net)}</td></tr>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${b.gstin ? 'Tax invoice' : 'Receipt'} ${esc(o.number)}</title>
  <style>body{font:13px/1.5 Inter,Arial,sans-serif;color:#111010;max-width:820px;margin:30px auto;padding:0 20px}h1{font-size:28px;letter-spacing:-.04em;margin:0}table{width:100%;border-collapse:collapse;margin:20px 0}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #e9e4de;vertical-align:top}th{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#8a8178}small{color:#8a8178}.grid{display:flex;justify-content:space-between;gap:30px}.tot td{border:0;padding:3px 6px}@media print{button{display:none}}</style></head><body>
  <div class="grid"><div><h1>FIGLO✦</h1><div>${esc(b.legalName)}<br>${esc(b.address)}${b.cin ? '<br>CIN ' + esc(b.cin) : ''}${b.gstin ? '<br>GSTIN ' + esc(b.gstin) : ''}<br>${esc(b.supportEmail)}</div></div>
  <div style="text-align:right"><b>${b.gstin ? 'TAX INVOICE' : 'ORDER RECEIPT'}</b><br>Order ${esc(o.number)}<br>${new Date(o.confirmed_at || o.placed_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric' })}<br>Status: ${esc(ORDER_TEXT[o.status])}</div></div>
  <p><b>Billed / shipped to</b><br>${esc(a.name)}<br>${esc(a.line1)}${a.line2 ? ', ' + esc(a.line2) : ''}<br>${esc(a.city)} ${esc(a.state)} ${esc(a.pin)}<br>${esc(o.phone)} · ${esc(o.email)}</p>
  <table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Discount</th><th>Taxable</th><th>GST</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
  <table class="tot" style="width:auto;margin-left:auto"><tr><td>Subtotal</td><td>${money(o.subtotal_paise)}</td></tr>${o.discount_paise ? `<tr><td>Discount ${o.coupon ? '(' + esc(o.coupon) + ')' : ''}</td><td>−${money(o.discount_paise)}</td></tr>` : ''}<tr><td>Shipping</td><td>${o.shipping_paise ? money(o.shipping_paise) : 'Free'}</td></tr><tr><td><b>Total paid</b></td><td><b>${money(o.total_paise)}</b></td></tr></table>
  <p><small>Prices are inclusive of GST. ${b.gstin ? (a.state && b.state && a.state.toLowerCase() === b.state.toLowerCase() ? 'CGST + SGST (intra-state).' : 'IGST (inter-state).') : 'GST invoice will be issued once GST registration is active.'} This is a computer-generated document.</small></p>
  <p class="noprint"><small>To save a PDF: press Ctrl+P (Cmd+P on Mac) → “Save as PDF”.</small></p></body></html>`;
}

module.exports = { ORDER_TEXT, orderSummary, listOrders, orderDetail, publicTracking, invoiceHtml };
