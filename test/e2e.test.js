// End-to-end tests: real server + real PostgreSQL + mocked Razorpay/Resend/WhatsApp/Shiprocket/Google.
// Run: TEST_DATABASE_URL=postgres://… npm test   (the database is wiped first — never point this at production)
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { spawn } = require('child_process');
const path = require('path');
const { Pool, types } = require('pg');
const { startMock } = require('./mock-providers');

types.setTypeParser(20, v => parseInt(v, 10));
const DBURL = process.env.TEST_DATABASE_URL;
if (!DBURL) { console.error('Set TEST_DATABASE_URL to a throwaway PostgreSQL database'); process.exit(1); }
const PORT = 3399, MOCK = 4999, BASE = `http://127.0.0.1:${PORT}`, M = `http://127.0.0.1:${MOCK}`;
const SECRET = 'rzp_secret_test', WH = 'rzp_webhook_secret', WA_SECRET = 'wa_app_secret', SR_TOKEN = 'sr_hook_token_123456';
let server, mock, pool;

// Google test key
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', alg: 'RS256', use: 'sig' };
const googleToken = (email, sub) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'test-client.apps.googleusercontent.com', sub, email, email_verified: true, name: 'Khushboo Kumari', exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  return `${h}.${p}.${crypto.createSign('RSA-SHA256').update(`${h}.${p}`).sign(privateKey).toString('base64url')}`;
};

class Client {
  constructor(ip) { this.ip = ip || `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`; this.jar = {}; }
  async call(method, p, body, extra = {}) {
    const headers = { 'X-Forwarded-For': this.ip, Origin: BASE, Cookie: Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra };
    const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); const v = kv.slice(i + 1); if (/Max-Age=0/.test(c)) delete this.jar[kv.slice(0, i)]; else this.jar[kv.slice(0, i)] = v; }
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  }
  get(p) { return this.call('GET', p); }
  post(p, b = {}, h) { return this.call('POST', p, b, h); }
}
const q = async (sql, params) => (await pool.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, label, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(150); }
  throw new Error('Timed out waiting for ' + label);
}
const mockState = async () => (await fetch(M + '/__state')).json();
const pay = async (rzpOrderId, extra = {}) => (await fetch(M + '/__pay', { method: 'POST', body: JSON.stringify({ order_id: rzpOrderId, ...extra }) })).json();
const sig = (o, p) => crypto.createHmac('sha256', SECRET).update(`${o}|${p}`).digest('hex');
const rzpHook = async (event, entity, eventId = crypto.randomUUID(), key = 'payment') => {
  const raw = JSON.stringify({ event, payload: { [key]: { entity } } });
  const r = await fetch(BASE + '/api/hooks/razorpay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': crypto.createHmac('sha256', WH).update(raw).digest('hex'), 'X-Razorpay-Event-Id': eventId }, body: raw });
  return { status: r.status, body: await r.json() };
};
const srHook = async (body, token = SR_TOKEN) => { const r = await fetch(BASE + '/api/hooks/logistics', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': token }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const runTask = (admin, name) => admin.post(`/api/admin/tasks/${name}/run`);
const ADDRESS = { name: 'Ananya Sharma', phone: '9876543210', line1: '12 Palm Grove, Bandra West', city: 'Mumbai', state: 'Maharashtra', pin: '400050' };

async function signup(c, email, name = 'Test Shopper') {
  const r = await c.post('/api/auth/signup', { name, email, password: 'Passw0rd!', consent: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.user;
}
async function buy(c, items, { coupon, address = ADDRESS, key = crypto.randomUUID() } = {}) {
  for (const it of items) { const r = await c.post('/api/cart', { id: it.id, size: it.size, delta: it.qty || 1 }); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  if (coupon) assert.equal((await c.post('/api/cart/coupon', { code: coupon })).status, 200);
  return c.post('/api/checkout', { address, idempotencyKey: key, acceptTerms: true });
}
async function payAndVerify(c, co) {
  const p = await pay(co.rzp_order_id);
  return c.post('/api/checkout/verify', { order_id: co.order_id, razorpay_order_id: co.rzp_order_id, razorpay_payment_id: p.id, razorpay_signature: sig(co.rzp_order_id, p.id) });
}

before(async () => {
  pool = new Pool({ connectionString: DBURL });
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  mock = await startMock(MOCK, { googleJwk: jwk });
  server = spawn(process.execPath, [path.join(__dirname, '../server/server.js')], {
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: DBURL, PORT: String(PORT), APP_URL: BASE, TRUST_PROXY: '1', APP_SECRET: 'x'.repeat(40),
      RAZORPAY_KEY_ID: 'rzp_test_figlo', RAZORPAY_KEY_SECRET: SECRET, RAZORPAY_WEBHOOK_SECRET: WH, RAZORPAY_API_BASE: M,
      RESEND_API_KEY: 're_test', RESEND_API_BASE: M, WHATSAPP_ACCESS_TOKEN: 'wa', WHATSAPP_PHONE_NUMBER_ID: '1234', WHATSAPP_APP_SECRET: WA_SECRET, WHATSAPP_VERIFY_TOKEN: 'verify-me', WHATSAPP_API_BASE: M,
      SHIPROCKET_EMAIL: 'ops@figlo.in', SHIPROCKET_PASSWORD: 'pw', SHIPROCKET_WEBHOOK_TOKEN: SR_TOKEN, SHIPROCKET_API_BASE: M,
      GOOGLE_CLIENT_IDS: 'test-client.apps.googleusercontent.com', GOOGLE_CERTS_URL: M + '/certs', ADMIN_EMAILS: 'founder@figlo.in',
      RETURN_WAREHOUSE_ADDRESS: 'Unit 4, Logistics Park', RETURN_WAREHOUSE_CITY: 'Bhiwandi', RETURN_WAREHOUSE_STATE: 'Maharashtra', RETURN_WAREHOUSE_PINCODE: '421302', RETURN_WAREHOUSE_PHONE: '9000000000',
      QUEUE_BACKOFF_MS: '150', SEED_STOCK: '25', GOOGLE_MAPS_API_KEY: '', UNSPLASH_ACCESS_KEY: '', OPS_ALERT_WEBHOOK_URL: '', SENTRY_DSN: '', LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'ignore', process.env.SHOW_SERVER_LOGS ? 'inherit' : 'ignore'],
  });
  await waitFor(async () => { try { return (await fetch(BASE + '/ready')).ok; } catch { return false; } }, 'server start', 20000);
});
after(async () => { server && server.kill('SIGTERM'); mock && mock.server.close(); await sleep(300); await pool.end(); });

const S = {}; // shared state across tests

test('health and readiness', async () => {
  assert.equal((await fetch(BASE + '/health')).status, 200);
  const r = await (await fetch(BASE + '/ready')).json();
  assert.equal(r.ok, true);
});

test('Google sign-in creates the founder account and ADMIN_EMAILS promotes it', async () => {
  S.admin = new Client('10.9.9.9');
  const r = await S.admin.post('/api/auth/google', { credential: googleToken('founder@figlo.in', 'g-founder'), consent: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.role, 'ADMIN');
  const bad = await new Client().post('/api/auth/google', { credential: googleToken('x@y.com', 'g2').slice(0, -4) + 'AAAA' });
  assert.equal(bad.status, 401);
});

test('checkout → payment → confirmation, with idempotent replay, stock and notifications', async () => {
  S.a = new Client('10.1.1.1');
  S.aUser = await signup(S.a, 'ananya@example.com', 'Ananya Sharma');
  const key = crypto.randomUUID();
  const co = await buy(S.a, [{ id: 1, size: 'M', qty: 2 }, { id: 21 }], { coupon: 'FIGLO10', key });
  assert.equal(co.status, 200, JSON.stringify(co.body));
  assert.match(co.body.rzp_order_id, /^order_/);
  const again = await S.a.post('/api/checkout', { address: ADDRESS, idempotencyKey: key, acceptTerms: true });
  assert.equal(again.body.rzp_order_id, co.body.rzp_order_id, 'same key must return the same payment order');
  const inv = await one(`SELECT on_hand, reserved FROM inventory i JOIN variants v ON v.id=i.variant_id WHERE v.sku='FG-1-M'`);
  assert.deepEqual(inv, { on_hand: 25, reserved: 2 });
  const v = await payAndVerify(S.a, co.body);
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal(v.body.paid, true);
  S.order1 = co.body.order_id;
  const o = await one('SELECT * FROM orders WHERE number=$1', [S.order1]);
  assert.equal(o.status, 'CONFIRMED');
  assert.equal(o.total_paise, o.subtotal_paise - o.discount_paise + o.shipping_paise);
  assert.equal(o.discount_paise, Math.round((9600 * 2 + 14500) * 0.10) * 100);
  assert.deepEqual(await one(`SELECT on_hand, reserved FROM inventory i JOIN variants v ON v.id=i.variant_id WHERE v.sku='FG-1-M'`), { on_hand: 23, reserved: 0 });
  const items = await q('SELECT discount_paise FROM order_items WHERE order_id=$1', [o.id]);
  assert.equal(items.reduce((s, i) => s + i.discount_paise, 0), o.discount_paise, 'discount allocation must add up exactly');
  const cart = await S.a.get('/api/cart');
  assert.equal(cart.body.count, 0);
  await waitFor(async () => { const st = await mockState(); return st.emails.some(e => e.subject.includes(S.order1)) && st.whatsapp.some(w => w.template.name === 'figlo_order_confirmed'); }, 'confirmation email + WhatsApp');
  const wa = (await mockState()).whatsapp.find(w => w.template.name === 'figlo_order_confirmed');
  assert.equal(wa.to, '919876543210');
  assert.equal(wa.template.components[0].parameters[1].text, S.order1);
});

test('Razorpay webhooks: bad signature rejected, duplicate delivery and replays are harmless', async () => {
  const o = await one('SELECT * FROM orders WHERE number=$1', [S.order1]);
  const p = await one('SELECT * FROM payments WHERE order_id=$1', [o.id]);
  const entity = { id: p.gateway_payment_id, order_id: o.razorpay_order_id, amount: o.total_paise, currency: 'INR', status: 'captured', method: 'upi' };
  const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity } } });
  const bad = await fetch(BASE + '/api/hooks/razorpay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': 'nope' }, body: raw });
  assert.equal(bad.status, 401);
  const id = crypto.randomUUID();
  assert.equal((await rzpHook('payment.captured', entity, id)).status, 200);
  assert.equal((await rzpHook('payment.captured', entity, id)).body.duplicate, true);
  assert.equal((await one('SELECT count(*)::int n FROM payments WHERE order_id=$1', [o.id])).n, 1);
  assert.equal((await one('SELECT status FROM orders WHERE id=$1', [o.id])).status, 'CONFIRMED');
});

test('no overselling: 25 shoppers race for 5 units', async () => {
  const v = await one(`SELECT v.id FROM variants v WHERE sku='FG-2-S'`);
  const r = await S.admin.post(`/api/admin/inventory/${v.id}`, { set: 5, reason: 'test' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const shoppers = await Promise.all(Array.from({ length: 25 }, async (_, i) => { const c = new Client(`10.2.${i}.1`); await signup(c, `racer${i}@example.com`); await c.post('/api/cart', { id: 2, size: 'S', delta: 1 }); return c; }));
  const results = await Promise.all(shoppers.map(c => c.post('/api/checkout', { address: ADDRESS, idempotencyKey: crypto.randomUUID(), acceptTerms: true })));
  const won = results.filter(x => x.status === 200), lost = results.filter(x => x.status === 409);
  assert.equal(won.length, 5, 'exactly the available units can be reserved: ' + results.map(x => x.status).join(','));
  assert.equal(lost.length, 20);
  assert.ok(lost.every(x => x.body.code === 'OUT_OF_STOCK'));
  assert.deepEqual(await one('SELECT on_hand, reserved FROM inventory WHERE variant_id=$1', [v.id]), { on_hand: 5, reserved: 5 });
  // two of the winners pay; the other three walk away
  S.racers = won.map((w, i) => ({ c: shoppers[results.indexOf(w)], co: w.body }));
  for (const x of S.racers.slice(0, 2)) assert.equal((await payAndVerify(x.c, x.co)).body.paid, true);
  await pool.query(`UPDATE orders SET hold_expires_at = now() - interval '10 minutes' WHERE status='PENDING_PAYMENT'`);
  const t = await runTask(S.admin, 'expire-holds');
  assert.equal(t.status, 200);
  assert.deepEqual(await one('SELECT on_hand, reserved FROM inventory WHERE variant_id=$1', [v.id]), { on_hand: 3, reserved: 0 });
  S.variantS2 = v.id;
});

test('late payment after expiry: confirmed if stock remains, refunded if it sold out', async () => {
  const [late1, late2] = S.racers.slice(2);
  const p1 = await pay(late1.co.rzp_order_id);
  const h1 = await rzpHook('payment.captured', p1);
  assert.equal(h1.status, 200);
  assert.equal((await one('SELECT status FROM orders WHERE number=$1', [late1.co.order_id])).status, 'CONFIRMED');
  assert.deepEqual(await one('SELECT on_hand, reserved FROM inventory WHERE variant_id=$1', [S.variantS2]), { on_hand: 2, reserved: 0 });
  await S.admin.post(`/api/admin/inventory/${S.variantS2}`, { set: 0, reason: 'sold elsewhere' });
  const p2 = await pay(late2.co.rzp_order_id);
  await rzpHook('payment.captured', p2);
  const o2 = await one('SELECT * FROM orders WHERE number=$1', [late2.co.order_id]);
  assert.equal(o2.status, 'CANCELLED');
  await waitFor(async () => (await one(`SELECT status FROM refunds WHERE order_id=$1`, [o2.id]) || {}).status === 'PROCESSED', 'auto refund processed');
  assert.equal((await one('SELECT status FROM payments WHERE order_id=$1', [o2.id])).status, 'REFUNDED');
});

test('payment failure sends a recovery message; resume payment works', async () => {
  const c = new Client('10.3.3.3');
  await signup(c, 'fail@example.com');
  const co = await buy(c, [{ id: 22, size: 'Medium' }]);
  const pf = await pay(co.body.rzp_order_id, { status: 'failed' });
  assert.equal((await rzpHook('payment.failed', pf)).status, 200);
  await waitFor(async () => (await mockState()).whatsapp.some(w => w.template.name === 'figlo_payment_failed'), 'payment failed WhatsApp');
  const again = await c.post(`/api/orders/${co.body.order_id}/pay`);
  assert.equal(again.body.rzp_order_id, co.body.rzp_order_id);
  assert.equal((await payAndVerify(c, co.body)).body.paid, true);
});

test('payment reconciliation recovers an order when both browser and webhook were lost', async () => {
  const c = new Client('10.4.4.4');
  await signup(c, 'lost@example.com');
  const co = await buy(c, [{ id: 23 }]);
  await pay(co.body.rzp_order_id);
  await pool.query(`UPDATE orders SET placed_at = now() - interval '5 minutes' WHERE number=$1`, [co.body.order_id]);
  await runTask(S.admin, 'reconcile-payments');
  assert.equal((await one('SELECT status FROM orders WHERE number=$1', [co.body.order_id])).status, 'CONFIRMED');
});

test('Shiprocket: booking, tracking webhooks, order status and customer updates', async () => {
  const o = await one('SELECT * FROM orders WHERE number=$1', [S.order1]);
  const brands = await q('SELECT DISTINCT brand_id FROM order_items WHERE order_id=$1 AND shippable ORDER BY brand_id', [o.id]);
  for (const b of brands) assert.equal((await S.admin.post(`/api/admin/orders/${S.order1}/ship`, { brandId: b.brand_id })).status, 200);
  const ships = await waitFor(async () => { const s = await q(`SELECT * FROM shipments WHERE order_id=$1 AND status='PICKUP_SCHEDULED'`, [o.id]); return s.length === brands.length && s; }, 'shipments booked');
  assert.equal((await one('SELECT status FROM orders WHERE id=$1', [o.id])).status, 'PROCESSING');
  assert.equal((await srHook({ awb: ships[0].awb, current_status: 'PICKED UP' }, 'wrong-token')).status, 401);
  const stamp = d => `${String(d).padStart(2, '0')} 12 2026 10:00:00`;
  for (const s of ships) await srHook({ awb: s.awb, current_status: 'PICKED UP', current_timestamp: stamp(1), scans: [{ date: '2026-12-01 09:00:00', 'sr-status-label': 'PICKED UP', activity: 'Shipment picked up', location: 'Mumbai' }] });
  assert.equal((await one('SELECT status FROM orders WHERE id=$1', [o.id])).status, 'SHIPPED');
  await srHook({ awb: ships[0].awb, current_status: 'OUT FOR DELIVERY', current_timestamp: stamp(2) });
  await srHook({ awb: ships[0].awb, current_status: 'DELIVERED', current_timestamp: stamp(3) });
  await srHook({ awb: ships[0].awb, current_status: 'IN TRANSIT', current_timestamp: stamp(1) }); // late, out-of-order scan must not regress
  assert.equal((await one('SELECT status FROM shipments WHERE id=$1', [ships[0].id])).status, 'DELIVERED');
  assert.equal((await one('SELECT status FROM orders WHERE id=$1', [o.id])).status, 'SHIPPED', 'one of two parcels delivered');
  for (const s of ships.slice(1)) await srHook({ awb: s.awb, current_status: 'DELIVERED', current_timestamp: stamp(3) });
  assert.equal((await one('SELECT status FROM orders WHERE id=$1', [o.id])).status, 'DELIVERED');
  await waitFor(async () => { const n = (await mockState()).whatsapp.map(w => w.template.name); return ['figlo_order_shipped', 'figlo_out_for_delivery', 'figlo_order_delivered'].every(t => n.includes(t)); }, 'shipping WhatsApps');
  const tr = await new Client().get('/api/track/' + ships[0].awb);
  assert.equal(tr.status, 200);
  assert.equal(tr.body.status, 'DELIVERED');
  assert.ok(!JSON.stringify(tr.body).includes('Ananya'), 'public tracking must not leak names');
  const d = await S.a.get('/api/orders/' + S.order1);
  assert.equal(d.body.returns.open, true);
  S.order1Id = o.id;
});

test('return → reverse pickup → received → QC → partial refund + restock', async () => {
  const d = await S.a.get('/api/orders/' + S.order1);
  const tank = d.body.returns.items.find(i => i.name === 'Aspire Tank');
  assert.ok(tank, 'fit item is returnable');
  assert.ok(!d.body.returns.items.some(i => i.name.includes('Mothership')), 'cosmetics are not returnable');
  const r = await S.a.post(`/api/orders/${S.order1}/returns`, { items: [{ id: tank.id, qty: 1 }], reason: 'SIZE_TOO_SMALL' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ret = await one('SELECT * FROM returns WHERE order_id=$1', [S.order1Id]);
  const item = await one('SELECT * FROM order_items WHERE id=$1', [tank.id]);
  assert.equal(ret.refund_paise, Math.floor((item.line_paise - item.discount_paise) / 2));
  assert.equal((await S.admin.post(`/api/admin/returns/${ret.id}/decide`, { approve: true })).status, 200);
  const rs = await waitFor(() => one(`SELECT * FROM shipments WHERE return_id=$1 AND awb IS NOT NULL`, [ret.id]), 'return pickup booked');
  assert.equal((await one('SELECT status FROM returns WHERE id=$1', [ret.id])).status, 'PICKUP_SCHEDULED');
  await srHook({ awb: rs.awb, current_status: 'PICKED UP', current_timestamp: '05 12 2026 10:00:00', is_return: 1 });
  await srHook({ awb: rs.awb, current_status: 'DELIVERED', current_timestamp: '07 12 2026 10:00:00', is_return: 1 });
  assert.equal((await one('SELECT status FROM returns WHERE id=$1', [ret.id])).status, 'RECEIVED');
  const before = await one(`SELECT on_hand FROM inventory i JOIN variants v ON v.id=i.variant_id WHERE v.sku='FG-1-M'`);
  assert.equal((await S.admin.post(`/api/admin/returns/${ret.id}/qc`, { pass: true, restock: true })).status, 200);
  await waitFor(async () => (await one('SELECT status FROM returns WHERE id=$1', [ret.id])).status === 'REFUNDED', 'return refunded');
  assert.equal((await one(`SELECT on_hand FROM inventory i JOIN variants v ON v.id=i.variant_id WHERE v.sku='FG-1-M'`)).on_hand, before.on_hand + 1);
  const p = await one('SELECT * FROM payments WHERE order_id=$1', [S.order1Id]);
  assert.equal(p.status, 'PARTIALLY_REFUNDED');
  assert.equal(p.refunded_paise, ret.refund_paise);
  const refundCall = (await mockState()).refunds;
  assert.ok(Object.values(refundCall).some(x => x.amount === ret.refund_paise));
});

test('customer cancellation before pickup refunds in full and restocks', async () => {
  const c = new Client('10.5.5.5');
  await signup(c, 'cancel@example.com');
  const co = await buy(c, [{ id: 3, size: 'UK 6' }]);
  await payAndVerify(c, co.body);
  const before = await one(`SELECT on_hand FROM inventory i JOIN variants v ON v.id=i.variant_id WHERE v.sku='FG-3-UK6'`);
  const r = await c.post(`/api/orders/${co.body.order_id}/cancel`, { reason: 'Ordered by mistake' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'CANCELLED');
  assert.equal((await one(`SELECT on_hand FROM inventory i JOIN variants v ON v.id=i.variant_id WHERE v.sku='FG-3-UK6'`)).on_hand, before.on_hand + 1);
  const o = await one('SELECT id FROM orders WHERE number=$1', [co.body.order_id]);
  await waitFor(async () => (await one('SELECT status FROM refunds WHERE order_id=$1', [o.id]) || {}).status === 'PROCESSED', 'cancel refund');
});

test('phone OTP over WhatsApp: wrong code, then sign in; cooldown enforced', async () => {
  const c = new Client('10.6.6.6');
  const s = await c.post('/api/auth/otp/send', { phone: '98111 22333' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.devCode, undefined, 'never reveal the code when WhatsApp is configured');
  assert.equal((await c.post('/api/auth/otp/send', { phone: '9811122333' })).status, 429);
  const msg = await waitFor(async () => (await mockState()).whatsapp.find(w => w.template.name === 'figlo_login_otp' && w.to === '919811122333'), 'OTP WhatsApp');
  const code = msg.template.components[0].parameters[0].text;
  assert.equal((await c.post('/api/auth/otp/verify', { phone: '9811122333', code: code === '000000' ? '111111' : '000000', consent: true })).status, 401);
  const noConsent = await c.post('/api/auth/otp/verify', { phone: '+91 98111 22333', code });
  assert.equal(noConsent.body.code, 'CONSENT_REQUIRED', 'new accounts need consent before the code is used');
  const ok = await c.post('/api/auth/otp/verify', { phone: '+91 98111 22333', code, consent: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.user.phone, '+919811122333');
  assert.equal((await c.post('/api/auth/otp/verify', { phone: '9811122333', code })).status, 400, 'codes are single-use');
});

test('WhatsApp delivery receipts update message status; permanent failures dead-letter', async () => {
  const n = await one(`SELECT * FROM notifications WHERE channel='WHATSAPP' AND status='SENT' LIMIT 1`);
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: n.provider_message_id, status: 'delivered', timestamp: '1' }] } }] }] });
  const r = await fetch(BASE + '/api/hooks/whatsapp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + crypto.createHmac('sha256', WA_SECRET).update(raw).digest('hex') }, body: raw });
  assert.equal(r.status, 200);
  assert.equal((await one('SELECT status FROM notifications WHERE id=$1', [n.id])).status, 'DELIVERED');
  const v = await fetch(`${BASE}/api/hooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42`);
  assert.equal(await v.text(), '42');
  // invalid recipient → non-retryable → DEAD on first attempt
  const c = new Client('10.7.7.7');
  await signup(c, 'deadletter@example.com');
  const co = await buy(c, [{ id: 24 }], { address: { ...ADDRESS, phone: '9999999999' } });
  await payAndVerify(c, co.body);
  const o = await one('SELECT id FROM orders WHERE number=$1', [co.body.order_id]);
  await waitFor(async () => (await one(`SELECT status FROM notifications WHERE order_id=$1 AND channel='WHATSAPP'`, [o.id])).status === 'DEAD', 'dead WhatsApp');
  assert.equal((await one(`SELECT status FROM notifications WHERE order_id=$1 AND channel='EMAIL'`, [o.id])).status, 'SENT', 'email still delivered');
});

test('transient email outage is retried with backoff until it succeeds', async () => {
  const c = new Client('10.8.8.8');
  await signup(c, 'retry@example.com');
  await waitFor(async () => (await mockState()).emails.some(e => e.to[0] === 'retry@example.com'), 'verification email first');
  await fetch(M + '/__fail', { method: 'POST', body: JSON.stringify({ path: '/emails', times: 2 }) });
  const co = await buy(c, [{ id: 25 }]);
  await payAndVerify(c, co.body);
  const o = await one('SELECT id FROM orders WHERE number=$1', [co.body.order_id]);
  const n = await waitFor(async () => { const x = await one(`SELECT * FROM notifications WHERE order_id=$1 AND channel='EMAIL' AND event='ORDER_CONFIRMED'`, [o.id]); return x && x.status === 'SENT' && x; }, 'email after retries', 15000);
  assert.ok(n.attempts >= 3, 'attempts: ' + n.attempts);
});

test('SLA watchdog flags late dispatch and tells the customer', async () => {
  const c = new Client('10.10.1.1');
  await signup(c, 'sla@example.com');
  const co = await buy(c, [{ id: 26 }]);
  await payAndVerify(c, co.body);
  await pool.query(`UPDATE orders SET confirmed_at = now() - interval '3 days' WHERE number=$1`, [co.body.order_id]);
  await runTask(S.admin, 'sla-watchdog');
  const o = await one('SELECT * FROM orders WHERE number=$1', [co.body.order_id]);
  assert.ok(o.sla_breached_at);
  await waitFor(async () => (await one(`SELECT 1 AS x FROM notifications WHERE order_id=$1 AND event='DELIVERY_DELAYED'`, [o.id])), 'delay notification');
});

test('brand partners only see their own brand; customers cannot reach admin', async () => {
  const c = new Client('10.11.1.1');
  const u = await signup(c, 'patmcgrath.partner@example.com', 'Brand Ops');
  assert.equal((await c.get('/api/admin/dashboard')).status, 403);
  const brand = await one(`SELECT id FROM brands WHERE name='Pat McGrath Labs'`);
  assert.equal((await S.admin.post('/api/admin/users/' + u.id, { role: 'BRAND_PARTNER', brand_id: brand.id })).status, 200);
  await c.post('/api/auth/login', { email: 'patmcgrath.partner@example.com', password: 'Passw0rd!' });
  const list = await c.get('/api/admin/orders');
  assert.equal(list.status, 200);
  for (const o of list.body) assert.ok((await one('SELECT 1 AS x FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.number=$1 AND oi.brand_id=$2', [o.number, brand.id])));
  const alo = await one(`SELECT o.number FROM orders o WHERE NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=o.id AND oi.brand_id=$1) AND status <> 'EXPIRED' LIMIT 1`, [brand.id]);
  assert.equal((await c.get('/api/admin/orders/' + alo.number)).status, 404);
  assert.equal((await c.get('/api/admin/users')).status, 403);
  assert.equal((await c.get('/api/admin/audit')).status, 403);
});

test('security: CSRF, content type, session revocation, immutable audit log', async () => {
  const c = new Client('10.12.1.1');
  await signup(c, 'sec@example.com');
  assert.equal((await c.post('/api/cart', { id: 1, size: 'S' }, { Origin: 'https://evil.example' })).status, 403);
  const form = await fetch(BASE + '/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '10.12.1.2' }, body: 'id=1' });
  assert.equal(form.status, 415);
  const other = new Client('10.12.1.3');
  await other.post('/api/auth/login', { email: 'sec@example.com', password: 'Passw0rd!' });
  assert.ok((await other.get('/api/me')).body.user);
  await c.post('/api/auth/logout-all');
  assert.equal((await other.get('/api/me')).body.user, null, 'logout everywhere revokes other sessions instantly');
  await assert.rejects(pool.query(`UPDATE audit_logs SET action='x'`), /append-only/);
  for (let i = 0; i < 6; i++) await new Client('10.12.9.9').post('/api/auth/login', { email: 'sec@example.com', password: 'wrong' });
  assert.equal((await new Client('10.12.9.9').post('/api/auth/login', { email: 'sec@example.com', password: 'Passw0rd!' })).status, 429);
  const h = await fetch(BASE + '/');
  assert.match(h.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('admin back office endpoints respond', async () => {
  for (const p of ['/api/admin/dashboard', '/api/admin/orders?status=ACTION', '/api/admin/inventory?low=1', '/api/admin/products', '/api/admin/coupons', '/api/admin/returns', '/api/admin/notifications', '/api/admin/jobs', '/api/admin/webhooks', '/api/admin/audit', '/api/admin/users', '/api/admin/brands', '/api/admin/health', `/api/admin/orders/${S.order1}`]) {
    const r = await S.admin.get(p);
    assert.equal(r.status, 200, p + ' ' + JSON.stringify(r.body).slice(0, 200));
  }
  const csv = await S.admin.get('/api/admin/orders.csv');
  assert.match(csv.body, /^number,status/);
  const inv = await S.admin.get(`/api/admin/orders/${S.order1}/invoice`);
  assert.match(inv.body, /ORDER RECEIPT|TAX INVOICE/);
  const created = await S.admin.post('/api/admin/products', { brand_id: 1, name: 'Testkit Studio Tank', price: 4200, sizes: 'XS,S,M', stock: 7, category: 'Tops', imgs: '/img/fit/f05.webp' });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const list = await new Client().get('/api/products?q=Testkit');
  assert.equal(list.body[0].stock.M, 7);
  const dash = await S.admin.get('/api/admin/dashboard');
  assert.ok(dash.body.week.orders >= 5);
});

test('legal: consent required, terms accepted at checkout, grievance ticket acknowledged', async () => {
  const c = new Client('10.13.1.1');
  const r = await c.post('/api/auth/signup', { name: 'No Consent', email: 'noconsent@example.com', password: 'Passw0rd!' });
  assert.equal(r.body.code, 'CONSENT_REQUIRED');
  await signup(c, 'legal@example.com');
  await c.post('/api/cart', { id: 21, delta: 1 });
  const noTerms = await c.post('/api/checkout', { address: ADDRESS, idempotencyKey: crypto.randomUUID() });
  assert.equal(noTerms.body.code, 'TERMS_REQUIRED');
  const co = await c.post('/api/checkout', { address: ADDRESS, idempotencyKey: crypto.randomUUID(), acceptTerms: true });
  assert.equal(co.status, 200);
  assert.ok((await one('SELECT terms_accepted_at FROM orders WHERE number=$1', [co.body.order_id])).terms_accepted_at);
  assert.ok((await one(`SELECT consent_at FROM users WHERE email='legal@example.com'`)).consent_at);
  const t = await c.post('/api/tickets', { kind: 'GRIEVANCE', subject: 'Late parcel', details: 'My parcel is late by a week', order: co.body.order_id });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.match(t.body.number, /^GR-\d+/);
  await waitFor(async () => (await mockState()).emails.some(e => e.subject.includes(t.body.number)), 'ticket acknowledgement');
  await waitFor(async () => (await one('SELECT status FROM tickets WHERE number=$1', [t.body.number])).status === 'ACKNOWLEDGED', 'ack status');
  const u = await S.admin.post('/api/admin/tickets/' + t.body.number, { status: 'RESOLVED', resolution: 'Courier delivered it today; ₹100 goodwill credit issued.' });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  const cfg = await (await fetch(BASE + '/api/config')).json();
  assert.equal(cfg.legal.legalName, 'Kapexis Technologies Private Limited');
  assert.equal((await fetch(BASE + '/privacy-policy')).status, 200);
});
