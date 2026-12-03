// Cart, pricing, checkout with stock holds, payment confirmation, cancellation, hold expiry and payment reconciliation.
'use strict';
const config = require('../config');
const { db, tx } = require('../db');
const queue = require('../lib/queue');
const log = require('../lib/log');
const razorpay = require('../providers/razorpay');
const { audit } = require('../lib/audit');
const { alert } = require('../lib/alerts');
const { fail, V } = require('../lib/http');
const { notify, inr, istTime } = require('./notify');
const { createRefund } = require('./refunds');

const rupees = p => Math.round(p) / 100;
const isStudentEmail = e => /\.(ac\.in|edu|edu\.in)$/i.test(String(e || '').split('@')[1] || '');

// ───────────── order state machine ─────────────
const FLOW = {
  PENDING_PAYMENT: ['CONFIRMED', 'EXPIRED', 'CANCELLED'],
  EXPIRED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
  PROCESSING: ['CONFIRMED', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
  PARTIALLY_SHIPPED: ['SHIPPED', 'DELIVERED', 'RTO'],
  SHIPPED: ['PARTIALLY_SHIPPED', 'DELIVERED', 'RTO'],
  DELIVERED: [],
  RTO: ['CANCELLED'],
  CANCELLED: [],
};
const canMove = (from, to) => (FLOW[from] || []).includes(to);

async function transition(h, order, to, { note = null, actor = 'system', isPublic = true } = {}) {
  if (order.status === to) return order;
  if (!canMove(order.status, to)) throw new Error(`Illegal order transition ${order.status} → ${to} (${order.number})`);
  const row = await h.one(
    `UPDATE orders SET status=$2, updated_at=now(),
       confirmed_at = CASE WHEN $2='CONFIRMED' THEN COALESCE(confirmed_at, now()) ELSE confirmed_at END,
       cancelled_at = CASE WHEN $2='CANCELLED' THEN now() ELSE cancelled_at END,
       delivered_at = CASE WHEN $2='DELIVERED' THEN COALESCE(delivered_at, now()) ELSE delivered_at END
     WHERE id=$1 AND status=$3 RETURNING *`, [order.id, to, order.status]);
  if (!row) throw new Error(`Order ${order.number} changed concurrently`);
  await h.q('INSERT INTO order_events (order_id, from_status, to_status, note, actor, public) VALUES ($1,$2,$3,$4,$5,$6)', [order.id, order.status, to, note, actor, isPublic]);
  await audit(h, { action: 'ORDER_STATUS_CHANGED', entityType: 'ORDER', entityId: order.id, before: { status: order.status }, after: { status: to, note } });
  return row;
}

// ───────────── cart ─────────────
const CART_LINES_SQL = `
  SELECT ci.variant_id, ci.qty, v.size, v.sku, v.track_inventory, v.weight_grams, v.is_active AS variant_active,
         p.id AS product_id, p.kind, p.world, p.name, p.slug, p.price_paise, p.imgs, p.brand_id, p.returnable, p.is_active AS product_active, p.hsn,
         b.name AS brand, COALESCE(i.on_hand,0) AS on_hand, COALESCE(i.reserved,0) AS reserved
  FROM cart_items ci JOIN variants v ON v.id=ci.variant_id JOIN products p ON p.id=v.product_id JOIN brands b ON b.id=p.brand_id
  LEFT JOIN inventory i ON i.variant_id=v.id WHERE ci.owner=$1 ORDER BY ci.added_at, ci.variant_id`;

async function ensureCart(h, owner) {
  await h.q('INSERT INTO carts (owner) VALUES ($1) ON CONFLICT (owner) DO NOTHING', [owner]);
}

async function validateCoupon(h, code, user, lines, subtotal) {
  if (!code) return null;
  const c = await h.one('SELECT * FROM coupons WHERE code=$1', [code]);
  const now = Date.now();
  if (!c || !c.is_active || (c.starts_at && new Date(c.starts_at) > now) || (c.ends_at && new Date(c.ends_at) < now)) return { code, ok: false, note: `${code} isn't active any more` };
  const res = { code, label: c.label, ok: true, note: '', discount: 0, freeShip: false };
  if (c.max_uses !== null && c.used_count >= c.max_uses) return { ...res, ok: false, note: `${code} has been fully redeemed` };
  if (subtotal < c.min_paise) return { ...res, ok: false, note: `Add ${inr(c.min_paise - subtotal)} more to use ${code}` };
  if (c.student && !(user && isStudentEmail(user.email))) return { ...res, ok: false, note: `${code} needs a college email (.ac.in / .edu). Sign in with one.` };
  if (c.student && !user.email_verified_at) return { ...res, ok: false, note: `Confirm your college email first (check your inbox, or resend from My account) to use ${code}` };
  if (c.per_user_limit !== null) {
    if (!user) return { ...res, ok: false, note: `Sign in to use ${code}` };
    const used = await h.one(`SELECT count(*)::int AS n FROM orders WHERE user_id=$1 AND coupon=$2 AND status NOT IN ('PENDING_PAYMENT','EXPIRED','CANCELLED')`, [user.id, code]);
    if (used.n >= c.per_user_limit) return { ...res, ok: false, note: `You've already used ${code}` };
  }
  const eligible = lines.filter(l => !c.world || l.world === c.world);
  const eligibleTotal = eligible.reduce((s, l) => s + l.line_paise, 0);
  if (c.type === 'pct') res.discount = Math.round(eligibleTotal * c.value / 100 / 100) * 100; // whole rupees
  else if (c.type === 'flat') res.discount = Math.min(c.value * 100, subtotal);
  else if (c.type === 'ship') res.freeShip = true;
  if ((c.type === 'pct' || c.type === 'flat') && !res.discount) return { ...res, ok: false, note: c.world ? `${code} applies to ${c.world === 'glow' ? 'Glow' : 'Fit'} items only` : `${code} doesn't apply to this bag` };
  res.eligibleIds = new Set(eligible.map(l => l.variant_id));
  return res;
}

async function priceCart(h, owner, user) {
  const cart = await h.one('SELECT * FROM carts WHERE owner=$1', [owner]);
  const rows = cart ? await h.all(CART_LINES_SQL, [owner]) : [];
  const lines = rows.map(r => {
    const available = r.track_inventory ? Math.max(0, r.on_hand - r.reserved) : Infinity;
    return { ...r, line_paise: r.price_paise * r.qty, available, shippable: r.kind === 'product', purchasable: r.product_active && r.variant_active };
  });
  const subtotal = lines.reduce((s, l) => s + l.line_paise, 0);
  const coupon = await validateCoupon(h, cart && cart.coupon, user, lines, subtotal);
  let discount = coupon && coupon.ok ? coupon.discount : 0;
  discount = Math.min(discount, subtotal);
  // Allocate the discount across eligible lines (exact paise, remainder on the last line) so partial refunds are precise.
  const elig = coupon && coupon.ok && discount ? lines.filter(l => coupon.eligibleIds.has(l.variant_id)) : [];
  const eligTotal = elig.reduce((s, l) => s + l.line_paise, 0);
  let left = discount;
  for (const [i, l] of elig.entries()) { l.discount_paise = i === elig.length - 1 ? left : Math.floor(discount * l.line_paise / eligTotal); left -= l.discount_paise; }
  for (const l of lines) l.discount_paise = l.discount_paise || 0;
  const anyShippable = lines.some(l => l.shippable);
  const freeShip = !anyShippable || subtotal >= config.commerce.freeShippingOverPaise || (coupon && coupon.ok && coupon.freeShip);
  const shipping = lines.length && !freeShip ? config.commerce.shippingFeePaise : 0;
  return { owner, lines, subtotal, discount, shipping, total: Math.max(0, subtotal - discount + shipping), coupon, anyShippable };
}

// API shape used by the website and app (rupees).
function cartView(p) {
  return {
    lines: p.lines.map(l => ({
      type: l.kind, id: l.product_id, variant_id: l.variant_id, size: l.size, qty: l.qty, name: l.name, brand: l.brand, img: (l.imgs || [])[0] || null,
      world: l.world, slug: l.slug, price: rupees(l.price_paise), line: rupees(l.line_paise),
      stock: l.available === Infinity ? null : l.available, problem: !l.purchasable ? 'No longer available' : l.available < l.qty ? (l.available ? `Only ${l.available} left` : 'Sold out') : null,
    })),
    subtotal: rupees(p.subtotal), discount: rupees(p.discount), shipping: rupees(p.shipping), total: rupees(p.total),
    coupon: p.coupon ? { code: p.coupon.code, label: p.coupon.label || p.coupon.code, ok: p.coupon.ok } : null,
    note: p.coupon && !p.coupon.ok ? p.coupon.note : '',
    free_over: rupees(config.commerce.freeShippingOverPaise), count: p.lines.reduce((s, l) => s + l.qty, 0),
  };
}

async function getCart(owner, user) { return cartView(await priceCart(db, owner, user)); }

async function updateCart(owner, user, { id, size, delta }) {
  const productId = V.int(id, 1, 1e9);
  const d = V.int(delta === undefined ? 1 : delta, -10, 10);
  if (!productId || d === null || d === 0) fail(400, 'Invalid cart update');
  const variants = await db.all(`SELECT v.*, p.is_active AS p_active, p.name FROM variants v JOIN products p ON p.id=v.product_id WHERE v.product_id=$1 ORDER BY v.sort`, [productId]);
  if (!variants.length) fail(404, 'Item not found');
  const sized = variants.some(v => v.size);
  const v = sized ? variants.find(x => x.size === V.str(size, 20)) : variants[0];
  if (!v) fail(400, 'Please choose a size');
  return tx(async t => {
    await ensureCart(t, owner);
    const cur = await t.one('SELECT qty FROM cart_items WHERE owner=$1 AND variant_id=$2 FOR UPDATE', [owner, v.id]);
    const next = Math.min(10, (cur ? cur.qty : 0) + d);
    if (d > 0) {
      if (!v.is_active || !v.p_active) fail(409, `${v.name} is no longer available`);
      if (v.track_inventory) {
        const inv = await t.one('SELECT on_hand - reserved AS available FROM inventory WHERE variant_id=$1', [v.id]);
        const available = inv ? inv.available : 0;
        if (available <= 0) fail(409, `${v.name}${v.size ? ' (' + v.size + ')' : ''} is sold out`, 'SOLD_OUT');
        if (next > available) fail(409, `Only ${available} left of ${v.name}${v.size ? ' (' + v.size + ')' : ''}`, 'LOW_STOCK');
      }
    }
    if (next <= 0) await t.q('DELETE FROM cart_items WHERE owner=$1 AND variant_id=$2', [owner, v.id]);
    else await t.q(`INSERT INTO cart_items (owner, variant_id, qty) VALUES ($1,$2,$3) ON CONFLICT (owner, variant_id) DO UPDATE SET qty=EXCLUDED.qty`, [owner, v.id, next]);
    await t.q('UPDATE carts SET updated_at=now() WHERE owner=$1', [owner]);
    return cartView(await priceCart(t, owner, user));
  });
}

async function setCoupon(owner, user, code) {
  const c = V.str(code, 30).toUpperCase();
  if (c) {
    const exists = await db.one('SELECT code FROM coupons WHERE code=$1 AND is_active', [c]);
    if (!exists) fail(400, "That code isn't valid");
  }
  await ensureCart(db, owner);
  await db.q('UPDATE carts SET coupon=$2, updated_at=now() WHERE owner=$1', [owner, c || null]);
  return getCart(owner, user);
}

async function mergeCarts(fromOwner, toOwner) {
  if (!fromOwner || fromOwner === toOwner) return;
  await tx(async t => {
    const from = await t.one('SELECT * FROM carts WHERE owner=$1 FOR UPDATE', [fromOwner]);
    if (!from) return;
    await ensureCart(t, toOwner);
    await t.q(`INSERT INTO cart_items (owner, variant_id, qty) SELECT $2, variant_id, qty FROM cart_items WHERE owner=$1
               ON CONFLICT (owner, variant_id) DO UPDATE SET qty = LEAST(10, cart_items.qty + EXCLUDED.qty)`, [fromOwner, toOwner]);
    if (from.coupon) await t.q('UPDATE carts SET coupon=COALESCE(coupon,$2) WHERE owner=$1', [toOwner, from.coupon]);
    await t.q('DELETE FROM carts WHERE owner=$1', [fromOwner]);
  });
}

// ───────────── checkout ─────────────
function parseAddress(a = {}, needFull) {
  const addr = { name: V.str(a.name, 80), phone: V.phoneIN(a.phone), line1: V.str(a.line1, 160), line2: V.str(a.line2, 160), city: V.str(a.city, 60), state: V.str(a.state, 60), pin: V.pin(a.pin) };
  if (!addr.phone) fail(400, 'Enter a valid 10-digit Indian mobile number', 'BAD_PHONE');
  if (!addr.name) fail(400, 'Please enter the name for this order', 'BAD_ADDRESS');
  if (needFull) {
    if (!addr.line1 || addr.line1.length < 6 || !addr.city || !addr.state) fail(400, 'Please complete your delivery address', 'BAD_ADDRESS');
    if (!addr.pin) fail(400, 'Enter a valid 6-digit PIN code', 'BAD_PIN');
  }
  return addr;
}

function paymentPayload(order, user) {
  return {
    key: config.razorpay.keyId, rzp_order_id: order.razorpay_order_id, amount: order.total_paise, currency: 'INR',
    order_id: order.number, order_number: order.number, hold_expires_at: order.hold_expires_at,
    prefill: { name: (order.address && order.address.name) || user.name, email: order.email || '', contact: order.phone || '' },
  };
}

const orderBrief = o => ({ id: o.number, number: o.number, status: o.status, total: rupees(o.total_paise) });

async function checkout(user, body) {
  const idem = V.str(body.idempotencyKey, 100);
  if (!idem || idem.length < 8) fail(400, 'Missing checkout key. Refresh the page and try again.', 'NO_IDEMPOTENCY_KEY');
  const mode = config.has.razorpay ? 'RAZORPAY' : config.commerce.demoPayments ? 'DEMO' : null;

  // Idempotent replay: same user + key → same order, never a second one.
  const existing = await db.one('SELECT * FROM orders WHERE user_id=$1 AND idempotency_key=$2', [user.id, idem]);
  if (existing) return replayCheckout(existing, user);

  const owner = 'u:' + user.id;
  const priced = await priceCart(db, owner, user);
  if (!priced.lines.length) fail(400, 'Your bag is empty');
  if (priced.coupon && !priced.coupon.ok) fail(400, priced.coupon.note, 'COUPON');
  const bad = priced.lines.find(l => !l.purchasable);
  if (bad) fail(409, `${bad.name} is no longer available. Remove it to continue.`, 'UNAVAILABLE');
  if (priced.total > 0 && !mode) fail(503, 'Payments are being set up. Please try again shortly.', 'PAYMENTS_DISABLED');
  const address = parseAddress(body.address, priced.anyShippable);
  const email = user.email || V.email(body.email);
  if (!email && priced.total > 0) fail(400, 'Add an email address for your receipt', 'NEED_EMAIL');
  const optIn = body.whatsappOptIn !== false;
  if (body.acceptTerms !== true) fail(400, 'Please accept the Terms, Privacy Policy and Return Policy to place your order', 'TERMS_REQUIRED');
  await db.q(`UPDATE users SET ${require('./auth').CONSENT_SQL} WHERE id=$1 AND consent_at IS NULL`, [user.id]);
  if (!user.name && address.name) await db.q(`UPDATE users SET name=$2 WHERE id=$1 AND name=''`, [user.id, address.name]);
  if (!user.email && email) await db.q('UPDATE users SET email=$2 WHERE id=$1 AND email IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE lower(email)=$2)', [user.id, email]).catch(() => {});

  let order;
  try {
    order = await tx(async t => {
      // Re-price inside the transaction and lock stock rows in a fixed order (variant id) so concurrent checkouts can't deadlock.
      const p = await priceCart(t, owner, user);
      if (!p.lines.length) fail(400, 'Your bag is empty');
      if (p.total !== priced.total) fail(409, 'Prices in your bag just changed. Please review and try again.', 'PRICE_CHANGED');
      const tracked = p.lines.filter(l => l.track_inventory).sort((a, b) => a.variant_id - b.variant_id);
      const short = [];
      for (const l of tracked) {
        const inv = await t.one('SELECT on_hand, reserved FROM inventory WHERE variant_id=$1 FOR UPDATE', [l.variant_id]);
        const available = inv ? inv.on_hand - inv.reserved : 0;
        if (available < l.qty) short.push(`${l.name}${l.size ? ' (' + l.size + ')' : ''}: ${available ? 'only ' + available + ' left' : 'sold out'}`);
      }
      if (short.length) fail(409, 'Some items just sold out — ' + short.join('; '), 'OUT_OF_STOCK');

      const holdMs = config.commerce.holdMinutes * 60e3;
      const seq = await t.one(`SELECT nextval('order_seq') AS n`);
      const o = await t.one(
        `INSERT INTO orders (number, user_id, idempotency_key, status, payment_mode, subtotal_paise, discount_paise, shipping_paise, total_paise, coupon, address, email, phone, whatsapp_opt_in, hold_expires_at, terms_accepted_at, terms_version)
         VALUES ($1,$2,$3,'PENDING_PAYMENT',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now() + ($14::int * interval '1 millisecond'), now(), '${String(config.business.termsVersion).replace(/'/g, '')}') RETURNING *`,
        ['FG-' + seq.n, user.id, idem, p.total === 0 ? 'FREE' : mode, p.subtotal, p.discount, p.shipping, p.total, p.coupon && p.coupon.ok ? p.coupon.code : null,
          JSON.stringify(address), email, address.phone, optIn, holdMs]);
      for (const l of p.lines) {
        await t.q(
          `INSERT INTO order_items (order_id, product_id, variant_id, brand_id, kind, name, size, sku, img, unit_paise, qty, line_paise, discount_paise, returnable, shippable)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [o.id, l.product_id, l.variant_id, l.brand_id, l.kind, l.name, l.size, l.sku, (l.imgs || [])[0] || null, l.price_paise, l.qty, l.line_paise, l.discount_paise, l.returnable, l.shippable]);
      }
      for (const l of tracked) {
        await t.q('UPDATE inventory SET reserved = reserved + $2, updated_at=now() WHERE variant_id=$1', [l.variant_id, l.qty]);
        await t.q(`INSERT INTO inventory_movements (variant_id, delta_reserved, reason, ref, actor) VALUES ($1,$2,'HOLD',$3,$4)`, [l.variant_id, l.qty, o.number, user.id]);
        await t.q('INSERT INTO stock_holds (order_id, variant_id, qty, expires_at) VALUES ($1,$2,$3,$4)', [o.id, l.variant_id, l.qty, o.hold_expires_at]);
      }
      await t.q(`INSERT INTO order_events (order_id, to_status, note, actor) VALUES ($1,'PENDING_PAYMENT','Order placed',$2)`, [o.id, user.id]);
      await audit(t, { action: 'ORDER_PLACED', entityType: 'ORDER', entityId: o.id, after: { number: o.number, total: o.total_paise, mode: o.payment_mode } });
      if (o.payment_mode !== 'RAZORPAY') return confirmInTx(t, o, { source: o.payment_mode.toLowerCase(), payment: { id: null, amount: o.total_paise, method: o.payment_mode.toLowerCase(), status: 'captured' } });
      return o;
    });
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'orders_idem') {
      await new Promise(r => setTimeout(r, 400));
      const again = await db.one('SELECT * FROM orders WHERE user_id=$1 AND idempotency_key=$2', [user.id, idem]);
      if (again) return replayCheckout(again, user);
    }
    throw err;
  }

  if (order.status !== 'PENDING_PAYMENT') return { paid: true, order: orderBrief(order) };

  // Create the Razorpay order outside the DB transaction; on failure release the stock immediately.
  try {
    const ro = await razorpay.createOrder({ amountPaise: order.total_paise, receipt: order.number, notes: { figlo_order_id: order.id, figlo_order: order.number } });
    order = await db.one('UPDATE orders SET razorpay_order_id=$2, updated_at=now() WHERE id=$1 RETURNING *', [order.id, ro.id]);
  } catch (err) {
    log.error('razorpay_create_order_failed', { err, order: order.number });
    await cancelPending(order.id, 'Payment gateway unavailable', 'system');
    alert('razorpay-create-failed', 'Razorpay order creation is failing — customers cannot pay', { level: 'critical', fields: { error: err.message } });
    fail(502, 'Our payment partner is not responding. You have not been charged — please try again in a minute.', 'GATEWAY_DOWN');
  }
  return paymentPayload(order, user);
}

async function replayCheckout(o, user) {
  if (o.status === 'PENDING_PAYMENT') {
    if (!o.razorpay_order_id) fail(409, 'Your order is being created. Please wait a moment.', 'IN_PROGRESS');
    if (new Date(o.hold_expires_at) < new Date()) fail(409, 'This checkout expired. Please check out again.', 'EXPIRED');
    return paymentPayload(o, user);
  }
  if (['EXPIRED', 'CANCELLED'].includes(o.status)) fail(409, 'This checkout expired. Please check out again.', 'EXPIRED');
  return { paid: true, order: orderBrief(o) };
}

// Resume payment for a pending order (e.g. from the "payment failed" WhatsApp link).
async function resumePayment(user, number) {
  const o = await db.one('SELECT * FROM orders WHERE number=$1 AND user_id=$2', [number, user.id]);
  if (!o) fail(404, 'Order not found');
  if (o.status !== 'PENDING_PAYMENT') fail(409, o.status === 'EXPIRED' ? 'This order expired and the items were released. Please order again.' : 'This order does not need payment.', 'NOT_PAYABLE');
  if (new Date(o.hold_expires_at) < new Date()) fail(409, 'The payment window for this order has closed.', 'EXPIRED');
  return paymentPayload(o, user);
}

// ───────────── payment confirmation (browser verify, webhook and reconciler all land here) ─────────────
async function confirmInTx(t, order, { source, payment, late = false }) {
  const holds = await t.all(`SELECT * FROM stock_holds WHERE order_id=$1 AND status='ACTIVE' ORDER BY variant_id FOR UPDATE`, [order.id]);
  for (const hld of holds) {
    await t.q('UPDATE inventory SET on_hand = on_hand - $2, reserved = reserved - $2, updated_at=now() WHERE variant_id=$1', [hld.variant_id, hld.qty]);
    await t.q(`INSERT INTO inventory_movements (variant_id, delta_on_hand, delta_reserved, reason, ref, actor) VALUES ($1,$2,$2,'SALE',$3,$4)`, [hld.variant_id, -hld.qty, order.number, source]);
  }
  await t.q(`UPDATE stock_holds SET status='COMMITTED' WHERE order_id=$1 AND status='ACTIVE'`, [order.id]);
  await t.q(
    `INSERT INTO payments (order_id, gateway, gateway_order_id, gateway_payment_id, amount_paise, status, method, raw)
     VALUES ($1,$2,$3,$4,$5,'CAPTURED',$6,$7) ON CONFLICT (gateway_payment_id) DO UPDATE SET status='CAPTURED', raw=EXCLUDED.raw, updated_at=now()`,
    [order.id, order.payment_mode, order.razorpay_order_id, payment.id, payment.amount, payment.method || null, payment.raw ? JSON.stringify(payment.raw) : null]);
  if (order.coupon) await t.q('UPDATE coupons SET used_count = used_count + 1 WHERE code=$1', [order.coupon]);
  const confirmed = await transition(t, order, 'CONFIRMED', { note: late ? 'Payment received after the hold expired — stock re-confirmed' : 'Payment received', actor: source });
  // Remove purchased items from the shopper's bag (anything added since stays).
  await t.q(`DELETE FROM cart_items WHERE owner=$1 AND variant_id IN (SELECT variant_id FROM order_items WHERE order_id=$2)`, ['u:' + order.user_id, order.id]);
  await t.q(`UPDATE carts SET coupon=NULL WHERE owner=$1 AND coupon=$2`, ['u:' + order.user_id, order.coupon]);
  await notify(t, 'ORDER_CONFIRMED', confirmed);
  const brands = await t.all('SELECT DISTINCT brand_id FROM order_items WHERE order_id=$1 AND shippable', [order.id]);
  if (brands.length && config.has.shiprocket && config.shiprocket.autoShip) {
    for (const b of brands) await queue.enqueue(t, 'shipment.create', { orderId: order.id, brandId: b.brand_id }, { dedupKey: `ship:${order.id}:${b.brand_id}` });
  }
  return confirmed;
}

// Razorpay auto-captures by default; if the account is set to manual capture, capture here.
async function ensureCaptured(payment) {
  if (payment.status === 'authorized') {
    try { return await razorpay.capture(payment.id, payment.amount); } catch (err) {
      if (/already been captured/i.test(err.message)) return razorpay.fetchPayment(payment.id);
      throw err;
    }
  }
  return payment;
}

/** Apply a captured Razorpay payment to its order. Idempotent; safe to call from several places at once. */
async function applyRazorpayPayment(payment, source) {
  if (!payment || !payment.order_id) return { status: 'IGNORED' };
  if (payment.status === 'authorized') payment = await ensureCaptured(payment);
  if (payment.status !== 'captured') return { status: 'NOT_CAPTURED' };

  const result = await tx(async t => {
    const order = await t.one('SELECT * FROM orders WHERE razorpay_order_id=$1 FOR UPDATE', [payment.order_id]);
    if (!order) return { status: 'UNKNOWN_ORDER' };
    const p = { id: payment.id, amount: payment.amount, method: payment.method, raw: payment };
    if (payment.amount !== order.total_paise || payment.currency !== 'INR') {
      await t.q(`INSERT INTO payments (order_id, gateway, gateway_order_id, gateway_payment_id, amount_paise, status, method, error, raw)
                 VALUES ($1,'RAZORPAY',$2,$3,$4,'CAPTURED',$5,'AMOUNT_MISMATCH',$6) ON CONFLICT (gateway_payment_id) DO NOTHING`,
        [order.id, order.razorpay_order_id, payment.id, payment.amount, payment.method, JSON.stringify(payment)]);
      return { status: 'AMOUNT_MISMATCH', order };
    }
    const known = await t.one('SELECT * FROM payments WHERE gateway_payment_id=$1', [payment.id]);
    if (known && known.status !== 'FAILED' && known.status !== 'AUTHORIZED') return { status: 'ALREADY_APPLIED', order };

    if (order.status === 'PENDING_PAYMENT') return { status: 'CONFIRMED', order: await confirmInTx(t, order, { source, payment: p }) };

    if (order.status === 'EXPIRED') {
      // Late payment: try to take the stock again; if it's gone, refund in full.
      const items = await t.all('SELECT oi.variant_id, oi.qty, v.track_inventory FROM order_items oi JOIN variants v ON v.id=oi.variant_id WHERE order_id=$1 ORDER BY oi.variant_id', [order.id]);
      let ok = true;
      for (const it of items.filter(i => i.track_inventory)) {
        const inv = await t.one('SELECT on_hand - reserved AS available FROM inventory WHERE variant_id=$1 FOR UPDATE', [it.variant_id]);
        if (!inv || inv.available < it.qty) { ok = false; break; }
      }
      if (ok) {
        for (const it of items.filter(i => i.track_inventory)) await t.q('UPDATE stock_holds SET status=\'ACTIVE\' WHERE order_id=$1 AND variant_id=$2', [order.id, it.variant_id]);
        for (const it of items.filter(i => i.track_inventory)) await t.q('UPDATE inventory SET reserved = reserved + $2 WHERE variant_id=$1', [it.variant_id, it.qty]);
        return { status: 'CONFIRMED_LATE', order: await confirmInTx(t, order, { source, payment: p, late: true }) };
      }
    }
    // Paid twice, paid after cancel, or stock gone → keep the payment on record and refund it.
    await t.q(`INSERT INTO payments (order_id, gateway, gateway_order_id, gateway_payment_id, amount_paise, status, method, raw)
               VALUES ($1,'RAZORPAY',$2,$3,$4,'CAPTURED',$5,$6) ON CONFLICT (gateway_payment_id) DO UPDATE SET status='CAPTURED', updated_at=now()`,
      [order.id, order.razorpay_order_id, payment.id, payment.amount, payment.method, JSON.stringify(payment)]);
    let o = order;
    const reason = order.status === 'EXPIRED' ? 'Paid after hold expired and the item sold out' : ['PENDING_PAYMENT', 'EXPIRED', 'CANCELLED'].includes(order.status) ? 'Paid after order was cancelled' : 'Duplicate payment';
    if (order.status === 'EXPIRED') o = await transition(t, order, 'CANCELLED', { note: reason, actor: source });
    const pay = await t.one('SELECT * FROM payments WHERE gateway_payment_id=$1', [payment.id]);
    await t.q('UPDATE payments SET refunded_paise = refunded_paise + $2 WHERE id=$1', [pay.id, payment.amount]);
    const r = await t.one(`INSERT INTO refunds (order_id, payment_id, amount_paise, reason, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [o.id, pay.id, payment.amount, reason, source]);
    await queue.enqueue(t, 'refund.process', { id: r.id }, { dedupKey: 'refund:' + r.id, maxAttempts: 8 });
    await t.q(`INSERT INTO order_events (order_id, kind, note, actor) VALUES ($1,'REFUND',$2,$3)`, [o.id, `${reason}: refund of ${inr(payment.amount)} initiated`, source]);
    if (reason !== 'Duplicate payment') await notify(t, 'ORDER_CANCELLED', o, { refundNote: `Your payment of ${inr(payment.amount)} is being refunded in full.` }, { dedupRef: payment.id });
    else await notify(t, 'REFUND_INITIATED', o, { amount: inr(payment.amount) }, { dedupRef: r.id });
    await audit(t, { actorType: 'SYSTEM', action: 'PAYMENT_AUTO_REFUNDED', entityType: 'ORDER', entityId: o.id, after: { paymentId: payment.id, reason } });
    return { status: 'REFUNDED', reason, order: o };
  });

  if (result.status === 'AMOUNT_MISMATCH') alert('payment-mismatch-' + payment.id, `Payment amount mismatch on ${result.order.number}: paid ${inr(payment.amount)}, expected ${inr(result.order.total_paise)}`, { level: 'critical' });
  if (result.status === 'UNKNOWN_ORDER') alert('payment-unknown-' + payment.id, `Captured payment ${payment.id} has no matching FIGLO order`, { level: 'critical', fields: { rzpOrder: payment.order_id, source } });
  if (result.status === 'REFUNDED') alert('payment-refunded-' + payment.id, `Auto-refund on ${result.order.number}: ${result.reason}`, { level: 'warn' });
  if (result.status === 'CONFIRMED_LATE') log.warn('payment_confirmed_late', { order: result.order.number });
  return result;
}

async function verifyCheckout(user, body) {
  const number = V.str(body.order_id || body.order_number, 40);
  const o = await db.one('SELECT * FROM orders WHERE number=$1 AND user_id=$2', [number, user.id]);
  if (!o) fail(404, 'Order not found');
  if (!['PENDING_PAYMENT', 'EXPIRED'].includes(o.status)) return { paid: !['CANCELLED'].includes(o.status), order: orderBrief(o) };
  if (body.razorpay_order_id !== o.razorpay_order_id || !razorpay.verifyCheckout(o.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
    await audit(db, { action: 'PAYMENT_SIGNATURE_INVALID', entityType: 'ORDER', entityId: o.id, after: { payment: V.str(body.razorpay_payment_id, 60) } });
    fail(400, 'We could not verify this payment. If money was debited, it will be confirmed or refunded automatically within minutes.', 'BAD_SIGNATURE');
  }
  const payment = await razorpay.fetchPayment(body.razorpay_payment_id);
  if (payment.order_id !== o.razorpay_order_id) fail(400, 'Payment does not belong to this order', 'BAD_PAYMENT');
  const r = await applyRazorpayPayment(payment, 'checkout');
  const fresh = await db.one('SELECT * FROM orders WHERE id=$1', [o.id]);
  if (['CONFIRMED', 'CONFIRMED_LATE', 'ALREADY_APPLIED'].includes(r.status) && fresh.status !== 'CANCELLED') return { paid: true, order: orderBrief(fresh) };
  if (r.status === 'NOT_CAPTURED') return { paid: false, pending: true, order: orderBrief(fresh), message: 'Payment is processing. We will confirm by WhatsApp and email.' };
  return { paid: false, order: orderBrief(fresh), message: r.status === 'REFUNDED' ? 'Sorry — these items sold out while you were paying. Your payment is being refunded in full.' : 'We could not confirm this payment yet.' };
}

async function recordPaymentFailure(payment) {
  return tx(async t => {
    const o = await t.one('SELECT * FROM orders WHERE razorpay_order_id=$1 FOR UPDATE', [payment.order_id]);
    if (!o) return null;
    await t.q(`INSERT INTO payments (order_id, gateway, gateway_order_id, gateway_payment_id, amount_paise, status, method, error, raw)
               VALUES ($1,'RAZORPAY',$2,$3,$4,'FAILED',$5,$6,$7) ON CONFLICT (gateway_payment_id) DO NOTHING`,
      [o.id, payment.order_id, payment.id, payment.amount, payment.method, [payment.error_code, payment.error_description].filter(Boolean).join(': ').slice(0, 300), JSON.stringify(payment)]);
    if (o.status === 'PENDING_PAYMENT') {
      await t.q(`INSERT INTO order_events (order_id, kind, note, actor, public) VALUES ($1,'PAYMENT',$2,'razorpay',FALSE)`, [o.id, `Payment attempt failed: ${payment.error_description || payment.error_code || 'unknown'}`]);
      await notify(t, 'PAYMENT_FAILED', o, { holdUntil: istTime(o.hold_expires_at) });
    }
    return o;
  });
}

// ───────────── cancellation ─────────────
async function releaseHolds(t, order, reason) {
  const holds = await t.all(`SELECT * FROM stock_holds WHERE order_id=$1 AND status='ACTIVE' ORDER BY variant_id FOR UPDATE`, [order.id]);
  for (const hld of holds) {
    await t.q('UPDATE inventory SET reserved = GREATEST(0, reserved - $2), updated_at=now() WHERE variant_id=$1', [hld.variant_id, hld.qty]);
    await t.q(`INSERT INTO inventory_movements (variant_id, delta_reserved, reason, ref, actor) VALUES ($1,$2,'RELEASE',$3,$4)`, [hld.variant_id, -hld.qty, order.number, reason]);
  }
  await t.q(`UPDATE stock_holds SET status='RELEASED' WHERE order_id=$1 AND status='ACTIVE'`, [order.id]);
  return holds.length;
}

async function cancelPending(orderId, reason, actor) {
  return tx(async t => {
    const o = await t.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    if (!o || o.status !== 'PENDING_PAYMENT') return o;
    await releaseHolds(t, o, 'cancel');
    return transition(t, o, 'CANCELLED', { note: reason, actor });
  });
}

const PRE_PICKUP = ['CREATED', 'AWB_ASSIGNED', 'PICKUP_SCHEDULED', 'CANCELLED'];

/** Cancel an order. Customers can cancel until the parcel is picked up; staff can also close RTO orders. */
async function cancelOrder({ orderId, reason, actor, byCustomer }) {
  return tx(async t => {
    const o = await t.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId]);
    if (!o) fail(404, 'Order not found');
    if (o.status === 'CANCELLED') return o;
    if (o.status === 'PENDING_PAYMENT' || o.status === 'EXPIRED') {
      await releaseHolds(t, o, 'cancel');
      return transition(t, o, 'CANCELLED', { note: reason, actor });
    }
    const ships = await t.all(`SELECT * FROM shipments WHERE order_id=$1 AND direction='FORWARD' FOR UPDATE`, [o.id]);
    const allowed = ['CONFIRMED', 'PROCESSING'].includes(o.status) && ships.every(s => PRE_PICKUP.includes(s.status));
    const rtoClose = o.status === 'RTO' && !byCustomer;
    if (!allowed && !rtoClose) fail(409, byCustomer ? 'This order has already shipped. You can request a return once it is delivered.' : `Cannot cancel an order in status ${o.status}`, 'NOT_CANCELLABLE');
    if (byCustomer) {
      const svc = await t.one(`SELECT count(*)::int AS n FROM order_items WHERE order_id=$1 AND kind IN ('event','service')`, [o.id]);
      if (svc.n) fail(409, `Bookings and event tickets are cancelled by our support team under the 24-hour rule. Write to ${config.business.supportEmail}.`, 'NOT_CANCELLABLE');
    }
    // Restock what never left (RTO stock comes back through the warehouse → restocked here too).
    const items = await t.all(`SELECT oi.*, v.track_inventory FROM order_items oi JOIN variants v ON v.id=oi.variant_id WHERE order_id=$1 ORDER BY oi.variant_id`, [o.id]);
    for (const it of items.filter(i => i.track_inventory)) {
      await t.q('UPDATE inventory SET on_hand = on_hand + $2, updated_at=now() WHERE variant_id=$1', [it.variant_id, it.qty - it.returned_qty]);
      await t.q(`INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, ref, actor) VALUES ($1,$2,$3,$4,$5)`, [it.variant_id, it.qty - it.returned_qty, rtoClose ? 'RTO_RESTOCK' : 'CANCEL_RESTOCK', o.number, actor]);
    }
    for (const s of ships.filter(x => x.status !== 'CANCELLED')) {
      await t.q(`UPDATE shipments SET status='CANCELLED', updated_at=now() WHERE id=$1 AND status IN ('CREATED','AWB_ASSIGNED','PICKUP_SCHEDULED')`, [s.id]);
      if (s.provider === 'SHIPROCKET' && s.provider_order_id && PRE_PICKUP.includes(s.status)) await queue.enqueue(t, 'shipment.cancel', { shipmentId: s.id }, { dedupKey: 'ship-cancel:' + s.id });
    }
    const cancelled = await transition(t, o, 'CANCELLED', { note: reason, actor });
    const paid = await t.one(`SELECT COALESCE(sum(amount_paise - refunded_paise),0)::bigint AS left FROM payments WHERE order_id=$1 AND status IN ('CAPTURED','PARTIALLY_REFUNDED')`, [o.id]);
    let refundNote = 'No payment was taken.';
    if (paid.left > 0) {
      const r = await createRefund(t, { order: cancelled, amountPaise: paid.left, reason: rtoClose ? 'Returned to origin (undelivered)' : 'Order cancelled', by: actor });
      if (r) refundNote = `A full refund of ${inr(r.amount_paise)} has been initiated.`;
    }
    await notify(t, 'ORDER_CANCELLED', cancelled, { refundNote });
    return cancelled;
  });
}

// ───────────── background tasks ─────────────
/** Expire unpaid orders whose hold ran out (+3 min grace for in-flight payments) and give the stock back. */
async function expireHolds() {
  return tx(async t => {
    const due = await t.all(`SELECT * FROM orders WHERE status='PENDING_PAYMENT' AND hold_expires_at < now() - interval '3 minutes' ORDER BY hold_expires_at LIMIT 200 FOR UPDATE SKIP LOCKED`);
    for (const o of due) {
      await releaseHolds(t, o, 'expiry');
      await transition(t, o, 'EXPIRED', { note: 'Payment not completed in time — items released', actor: 'cron' });
    }
    return due.length;
  });
}

/** Ask Razorpay about recent unpaid/expired orders so a missed webhook can never lose a paid order. */
async function reconcilePayments() {
  if (!config.has.razorpay) return { checked: 0 };
  const rows = await db.all(
    `SELECT id, number, razorpay_order_id FROM orders WHERE razorpay_order_id IS NOT NULL AND (
       (status='PENDING_PAYMENT' AND placed_at < now() - interval '2 minutes') OR
       (status='EXPIRED' AND updated_at > now() - interval '48 hours'))
     ORDER BY placed_at DESC LIMIT 60`);
  let fixed = 0;
  for (const o of rows) {
    try {
      const list = await razorpay.fetchOrderPayments(o.razorpay_order_id);
      for (const p of list.items || []) {
        if (p.status === 'captured' || p.status === 'authorized') {
          const r = await applyRazorpayPayment(p, 'reconcile');
          if (r.status !== 'ALREADY_APPLIED') { fixed++; log.warn('payment_reconciled', { order: o.number, payment: p.id, result: r.status }); }
        }
      }
    } catch (err) {
      log.error('reconcile_failed', { order: o.number, err });
    }
  }
  if (fixed) alert('reconcile-fixed', `Payment reconciliation recovered ${fixed} payment(s) that webhooks missed`, { level: 'info' });
  return { checked: rows.length, fixed };
}

module.exports = {
  FLOW, canMove, transition, priceCart, cartView, getCart, updateCart, setCoupon, mergeCarts, checkout, resumePayment, verifyCheckout,
  applyRazorpayPayment, recordPaymentFailure, cancelOrder, cancelPending, expireHolds, reconcilePayments, releaseHolds, rupees, orderBrief, isStudentEmail,
};
