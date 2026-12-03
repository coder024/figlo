// Shiprocket API client (aggregator: Delhivery, Bluedart, Xpressbees, Ekart… behind one account).
'use strict';
const config = require('../config');
const log = require('../lib/log');
const { NonRetryable } = require('../lib/queue');
const { safeEqual } = require('../lib/http');

let token = null, tokenAt = 0;

async function login() {
  const r = await fetch(config.shiprocket.base + '/v1/external/auth/login', {
    method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.shiprocket.email, password: config.shiprocket.password }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new NonRetryable('Shiprocket login failed: ' + (j.message || r.status));
  token = j.token; tokenAt = Date.now();
  return token;
}

async function call(method, pathname, body, retried = false) {
  if (!config.has.shiprocket) throw new NonRetryable('Shiprocket is not configured');
  if (!token || Date.now() - tokenAt > 8 * 864e5) await login(); // tokens last 10 days
  let r;
  try {
    r = await fetch(config.shiprocket.base + pathname, {
      method, signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new Error('Shiprocket unreachable: ' + err.message);
  }
  if (r.status === 401 && !retried) { token = null; return call(method, pathname, body, true); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const detail = j.message || (j.errors && JSON.stringify(j.errors)) || `HTTP ${r.status}`;
    const e = r.status >= 400 && r.status < 500 && r.status !== 429 ? new NonRetryable('Shiprocket: ' + detail) : new Error('Shiprocket: ' + detail);
    e.body = j;
    throw e;
  }
  return j;
}

const fmtDate = d => { const x = new Date(new Date(d).getTime() + 5.5 * 3600e3); return x.toISOString().slice(0, 16).replace('T', ' '); }; // IST "YYYY-MM-DD HH:mm"

function parcel(items) {
  const grams = items.reduce((s, i) => s + (i.weight_grams || 400) * i.qty, 0);
  const units = items.reduce((s, i) => s + i.qty, 0);
  return { weight: Math.max(0.1, +(grams / 1000).toFixed(2)), length: 30, breadth: 25, height: Math.min(40, 4 + units * 3) };
}

// Forward shipment for one brand's items in an order.
async function createForwardOrder({ ref, order, items, pickupLocation }) {
  const a = order.address;
  const [first, ...rest] = String(a.name || 'Customer').split(' ');
  const body = {
    order_id: ref, order_date: fmtDate(order.confirmed_at || order.placed_at), pickup_location: pickupLocation || config.shiprocket.defaultPickup,
    billing_customer_name: first, billing_last_name: rest.join(' ') || '.', billing_address: a.line1, billing_address_2: a.line2 || '',
    billing_city: a.city, billing_pincode: a.pin, billing_state: a.state, billing_country: 'India', billing_email: order.email || config.business.supportEmail,
    billing_phone: String(order.phone || a.phone || '').replace(/^\+91/, ''), shipping_is_billing: true,
    order_items: items.map(i => ({ name: i.name + (i.size ? ` (${i.size})` : ''), sku: i.sku, units: i.qty, selling_price: +(i.unit_paise / 100).toFixed(2), discount: +((i.discount_paise || 0) / 100 / i.qty).toFixed(2), hsn: i.hsn || '' })),
    payment_method: 'Prepaid', shipping_charges: 0, sub_total: +(items.reduce((s, i) => s + i.line_paise - (i.discount_paise || 0), 0) / 100).toFixed(2),
    ...parcel(items),
  };
  const j = await call('POST', '/v1/external/orders/create/adhoc', body);
  if (!j.shipment_id) throw new Error('Shiprocket did not return a shipment_id: ' + JSON.stringify(j).slice(0, 300));
  return { providerOrderId: String(j.order_id), providerShipmentId: String(j.shipment_id), awb: j.awb_code || null, courier: j.courier_name || null };
}

async function createReturnOrder({ ref, order, items, warehouse }) {
  const a = order.address;
  const [first, ...rest] = String(a.name || 'Customer').split(' ');
  const body = {
    order_id: ref, order_date: fmtDate(new Date()),
    pickup_customer_name: first, pickup_last_name: rest.join(' ') || '.', pickup_address: a.line1, pickup_address_2: a.line2 || '', pickup_city: a.city, pickup_state: a.state,
    pickup_country: 'India', pickup_pincode: a.pin, pickup_email: order.email || config.business.supportEmail, pickup_phone: String(order.phone || a.phone || '').replace(/^\+91/, ''),
    shipping_customer_name: warehouse.name, shipping_address: warehouse.address, shipping_city: warehouse.city, shipping_country: 'India',
    shipping_pincode: warehouse.pincode, shipping_state: warehouse.state, shipping_phone: warehouse.phone,
    order_items: items.map(i => ({ name: i.name + (i.size ? ` (${i.size})` : ''), sku: i.sku, units: i.qty, selling_price: +(i.unit_paise / 100).toFixed(2), qc_enable: false })),
    payment_method: 'Prepaid', sub_total: +(items.reduce((s, i) => s + i.unit_paise * i.qty, 0) / 100).toFixed(2), ...parcel(items),
  };
  const j = await call('POST', '/v1/external/orders/create/return', body);
  if (!j.shipment_id) throw new Error('Shiprocket did not return a return shipment_id: ' + JSON.stringify(j).slice(0, 300));
  return { providerOrderId: String(j.order_id), providerShipmentId: String(j.shipment_id) };
}

async function assignAwb(shipmentId, { isReturn = false } = {}) {
  const j = await call('POST', '/v1/external/courier/assign/awb', { shipment_id: +shipmentId, ...(isReturn ? { is_return: 1 } : {}) });
  const d = j.response && j.response.data;
  if (!(j.awb_assign_status === 1 && d && d.awb_code)) throw new Error('AWB not assigned: ' + (j.message || (d && d.awb_assign_error) || JSON.stringify(j).slice(0, 300)));
  return { awb: String(d.awb_code), courier: d.courier_name || null };
}

const schedulePickup = shipmentId => call('POST', '/v1/external/courier/generate/pickup', { shipment_id: [+shipmentId] });
const label = async shipmentId => { const j = await call('POST', '/v1/external/courier/generate/label', { shipment_id: [+shipmentId] }); return j.label_url || null; };
const cancelOrders = providerOrderIds => call('POST', '/v1/external/orders/cancel', { ids: providerOrderIds.map(Number) });
const track = awb => call('GET', `/v1/external/courier/track/awb/${encodeURIComponent(awb)}`);
const trackingUrl = awb => `https://shiprocket.co/tracking/${encodeURIComponent(awb)}`;

// ---------- status mapping ----------
function mapStatus(label) {
  const s = String(label || '').toUpperCase().replace(/_/g, ' ').trim();
  if (!s) return null;
  if (/^RTO.*DELIVERED/.test(s)) return 'RTO_DELIVERED';
  if (/^RTO|RETURN TO ORIGIN/.test(s)) return 'RTO_INITIATED';
  if (/CANCEL/.test(s)) return 'CANCELLED';
  if (/LOST|DESTROYED|DAMAGED/.test(s)) return 'LOST';
  if (/UNDELIVERED|NDR|FAILED ATTEMPT|NOT DELIVERED/.test(s)) return 'UNDELIVERED';
  if (/OUT FOR DELIVERY|^OFD/.test(s)) return 'OUT_FOR_DELIVERY';
  if (/^DELIVERED|PARTIAL DELIVERED|^FULFILLED|SELF FULFILLED/.test(s)) return 'DELIVERED';
  if (/PICKED UP|PICKUP DONE|PICKUP COMPLETE/.test(s)) return 'PICKED_UP';
  if (/IN TRANSIT|SHIPPED|REACHED|HUB|MISROUTED|DELAYED|DEPARTED|ARRIVED/.test(s)) return 'IN_TRANSIT';
  if (/PICKUP|OUT FOR PICKUP/.test(s)) return 'PICKUP_SCHEDULED';
  if (/AWB ASSIGNED|READY TO SHIP|MANIFEST|INVOICED|^NEW/.test(s)) return 'AWB_ASSIGNED';
  return null;
}

// Shiprocket sends "23 05 2026 11:43:52" or "2026-05-23 11:43:52" in IST.
function parseTime(v) {
  if (!v) return null;
  let m = String(v).match(/^(\d{2})[ -](\d{2})[ -](\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6] || '00'}+05:30`);
  m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}+05:30`);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const verifyWebhook = header => !!config.shiprocket.webhookToken && safeEqual(header, config.shiprocket.webhookToken);

module.exports = { createForwardOrder, createReturnOrder, assignAwb, schedulePickup, label, cancelOrders, track, trackingUrl, mapStatus, parseTime, verifyWebhook, _log: log };
