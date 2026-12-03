// Staff back office: dashboard, orders, inventory, catalogue, coupons, returns, messages, jobs, webhooks, audit, users, brands.
// Every query is scoped for BRAND_PARTNER users to their own brand.
'use strict';
const config = require('../config');
const { db, tx } = require('../db');
const queue = require('../lib/queue');
const { audit } = require('../lib/audit');
const { apiHealth } = require('../lib/alerts');
const { fail, V } = require('../lib/http');
const catalog = require('./catalog');
const { lastRun } = require('./watchdog');

const rupees = p => Math.round(p || 0) / 100;
const isBrand = u => u.role === 'BRAND_PARTNER';
const PAID = `('CONFIRMED','PROCESSING','PARTIALLY_SHIPPED','SHIPPED','DELIVERED','RTO')`;

async function dashboard(u) {
  const b = isBrand(u) ? u.brand_id : null;
  const scope = b ? `AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=o.id AND oi.brand_id=${+b})` : '';
  const tk = b ? { n: 0 } : await db.one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE due_at < now())::int AS overdue FROM tickets WHERE status NOT IN ('RESOLVED','REJECTED')`);
  const [today, week, pending, breached, rets, refunds, dead, notif, low, wh] = await Promise.all([
    db.one(`SELECT count(*)::int AS n, COALESCE(sum(total_paise),0)::bigint AS gmv FROM orders o WHERE status IN ${PAID} AND confirmed_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' ${scope}`),
    db.one(`SELECT count(*)::int AS n, COALESCE(sum(total_paise),0)::bigint AS gmv FROM orders o WHERE status IN ${PAID} AND confirmed_at >= now() - interval '7 days' ${scope}`),
    db.one(`SELECT count(*)::int AS n FROM orders o WHERE status IN ('CONFIRMED','PROCESSING') ${scope}`),
    db.one(`SELECT count(*)::int AS n FROM orders o WHERE sla_breached_at IS NOT NULL AND status IN ('CONFIRMED','PROCESSING','PARTIALLY_SHIPPED') ${scope}`),
    db.one(`SELECT count(*)::int AS n FROM returns r WHERE status IN ('REQUESTED','RECEIVED') ${b ? `AND EXISTS (SELECT 1 FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id WHERE ri.return_id=r.id AND oi.brand_id=${+b})` : ''}`),
    b ? { n: 0 } : db.one(`SELECT count(*)::int AS n FROM refunds WHERE status IN ('PENDING','INITIATED','FAILED')`),
    b ? { n: 0 } : db.one(`SELECT count(*)::int AS n FROM jobs WHERE status='DEAD'`),
    b ? { n: 0 } : db.one(`SELECT count(*)::int AS n FROM notifications WHERE status IN ('FAILED','DEAD') AND updated_at > now() - interval '24 hours'`),
    db.one(`SELECT count(*)::int AS n FROM inventory i JOIN variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id WHERE v.track_inventory AND p.is_active AND i.on_hand - i.reserved <= i.low_stock_threshold ${b ? `AND p.brand_id=${+b}` : ''}`),
    b ? { n: 0 } : db.one(`SELECT count(*)::int AS n FROM webhook_events WHERE status IN ('FAILED','REJECTED') AND received_at > now() - interval '24 hours'`),
  ]);
  const series = await db.all(`SELECT to_char(d, 'DD Mon') AS day, COALESCE(sum(o.total_paise),0)::bigint AS gmv, count(o.id)::int AS orders
    FROM generate_series((now() AT TIME ZONE 'Asia/Kolkata')::date - 13, (now() AT TIME ZONE 'Asia/Kolkata')::date, interval '1 day') d
    LEFT JOIN orders o ON (o.confirmed_at AT TIME ZONE 'Asia/Kolkata')::date = d::date AND o.status IN ${PAID} ${scope}
    GROUP BY d ORDER BY d`);
  return {
    today: { orders: today.n, gmv: rupees(today.gmv) }, week: { orders: week.n, gmv: rupees(week.gmv) },
    toDispatch: pending.n, slaBreached: breached.n, returnsToAction: rets.n, refundsOpen: refunds.n, deadJobs: dead.n, failedMessages24h: notif.n, lowStock: low.n, webhookFailures24h: wh.n, openTickets: tk.n, overdueTickets: tk.overdue || 0,
    series: series.map(s => ({ day: s.day, gmv: rupees(s.gmv), orders: s.orders })),
    integrations: b ? undefined : { razorpay: config.has.razorpay, razorpayWebhook: config.has.razorpayWebhook, email: config.has.email, whatsapp: config.has.whatsapp, shiprocket: config.has.shiprocket, google: config.has.google, alerts: !!config.ops.alertWebhook, sentry: !!config.ops.sentryDsn, autoShip: config.shiprocket.autoShip },
    warnings: b ? undefined : config.warnings,
    health: b ? undefined : apiHealth(), tasks: b ? undefined : lastRun,
  };
}

async function listOrders(u, q) {
  const params = [], where = ['1=1'];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('$?', '$' + params.length)); };
  if (isBrand(u)) add('EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id=o.id AND oi.brand_id=$?)', u.brand_id);
  const st = q.get('status');
  if (st === 'ACTION') where.push(`o.status IN ('CONFIRMED','PROCESSING')`);
  else if (st === 'SLA') where.push(`o.sla_breached_at IS NOT NULL AND o.status IN ('CONFIRMED','PROCESSING','PARTIALLY_SHIPPED')`);
  else if (st) add('o.status=$?', st);
  else where.push(`o.status <> 'EXPIRED'`);
  if (q.get('q')) { const s = '%' + q.get('q').trim().slice(0, 60).replace(/[%_]/g, '') + '%'; add(`(o.number ILIKE $? OR o.email ILIKE $? OR o.phone ILIKE $? OR o.address->>'name' ILIKE $?)`.replace(/\$\?/g, '$' + (params.length + 1)), s); }
  const page = Math.max(1, +q.get('page') || 1);
  const rows = await db.all(`SELECT o.id, o.number, o.status, o.total_paise, o.placed_at, o.confirmed_at, o.sla_breached_at, o.payment_mode, o.address->>'name' AS customer, o.address->>'city' AS city,
      (SELECT count(*) FROM order_items oi WHERE oi.order_id=o.id)::int AS items
    FROM orders o WHERE ${where.join(' AND ')} ORDER BY o.placed_at DESC LIMIT 50 OFFSET ${(page - 1) * 50}`, params);
  return rows.map(r => ({ ...r, total: rupees(r.total_paise) }));
}

async function orderAdmin(u, ref) {
  const o = await db.one(V.uuid(ref) ? 'SELECT * FROM orders WHERE id=$1' : 'SELECT * FROM orders WHERE number=$1', [ref]);
  if (!o) fail(404, 'Order not found');
  let items = await db.all('SELECT oi.*, b.name AS brand FROM order_items oi JOIN brands b ON b.id=oi.brand_id WHERE order_id=$1 ORDER BY oi.id', [o.id]);
  if (isBrand(u)) { items = items.filter(i => i.brand_id === u.brand_id); if (!items.length) fail(404, 'Order not found'); }
  const brandFilter = isBrand(u) ? ' AND brand_id=' + (+u.brand_id) : '';
  const [ships, events, payments, refunds, notes, rets, auditRows, user] = await Promise.all([
    db.all(`SELECT s.*, (SELECT json_agg(json_build_object('status', e.status, 'raw', e.raw_status, 'location', e.location, 'at', e.event_at) ORDER BY e.event_at DESC) FROM shipment_events e WHERE e.shipment_id=s.id) AS events FROM shipments s WHERE order_id=$1 ${brandFilter} ORDER BY created_at`, [o.id]),
    db.all('SELECT * FROM order_events WHERE order_id=$1 ORDER BY created_at, id', [o.id]),
    isBrand(u) ? [] : db.all('SELECT id, gateway, gateway_payment_id, amount_paise, refunded_paise, status, method, error, created_at FROM payments WHERE order_id=$1 ORDER BY created_at', [o.id]),
    isBrand(u) ? [] : db.all('SELECT * FROM refunds WHERE order_id=$1 ORDER BY created_at', [o.id]),
    isBrand(u) ? [] : db.all('SELECT id, event, channel, recipient, status, attempts, last_error, sent_at, delivered_at, created_at FROM notifications WHERE order_id=$1 ORDER BY created_at', [o.id]),
    db.all(`SELECT r.*, (SELECT json_agg(json_build_object('itemId', ri.order_item_id, 'qty', ri.qty, 'refund', ri.refund_paise)) FROM return_items ri WHERE ri.return_id=r.id) AS items FROM returns r WHERE order_id=$1 ORDER BY created_at`, [o.id]),
    isBrand(u) ? [] : db.all(`SELECT actor_type, actor_id, action, after, created_at FROM audit_logs WHERE entity_id IN ($1, $2) ORDER BY created_at DESC LIMIT 100`, [o.id, o.number]),
    isBrand(u) ? null : db.one('SELECT id, name, email, phone, created_at FROM users WHERE id=$1', [o.user_id]),
  ]);
  const brands = [...new Map(items.filter(i => i.shippable).map(i => [i.brand_id, i.brand])).entries()].map(([id, name]) => ({ id, name, shipment: ships.find(s => s.brand_id === id && s.direction === 'FORWARD' && s.status !== 'CANCELLED') || null }));
  return {
    order: { ...o, total: rupees(o.total_paise), subtotal: rupees(o.subtotal_paise), discount: rupees(o.discount_paise), shipping: rupees(o.shipping_paise), ...(isBrand(u) ? { email: undefined, phone: o.phone, razorpay_order_id: undefined } : {}) },
    customer: user, items: items.map(i => ({ ...i, unit: rupees(i.unit_paise), line: rupees(i.line_paise) })), brands, shipments: ships, events, payments: payments.map(p => ({ ...p, amount: rupees(p.amount_paise), refunded: rupees(p.refunded_paise) })),
    refunds: refunds.map(r => ({ ...r, amount: rupees(r.amount_paise) })), notifications: notes, returns: rets.map(r => ({ ...r, refund: rupees(r.refund_paise) })), audit: auditRows,
    shippingMode: config.has.shiprocket ? 'SHIPROCKET' : 'MANUAL',
  };
}

// ───────────── inventory & catalogue ─────────────
async function inventory(u, q) {
  const params = [], where = ['1=1'];
  if (isBrand(u)) { params.push(u.brand_id); where.push('p.brand_id=$' + params.length); }
  if (q.get('q')) { params.push('%' + q.get('q').slice(0, 60).replace(/[%_]/g, '') + '%'); where.push(`(p.name ILIKE $${params.length} OR v.sku ILIKE $${params.length})`); }
  if (q.get('low')) where.push('i.on_hand - i.reserved <= i.low_stock_threshold');
  return db.all(`SELECT v.id AS variant_id, v.sku, v.size, v.track_inventory, v.is_active AS variant_active, p.id AS product_id, p.name, p.kind, p.is_active, p.price_paise / 100.0 AS price, b.name AS brand,
      i.on_hand, i.reserved, i.on_hand - i.reserved AS available, i.low_stock_threshold
    FROM variants v JOIN products p ON p.id=v.product_id JOIN brands b ON b.id=p.brand_id JOIN inventory i ON i.variant_id=v.id
    WHERE ${where.join(' AND ')} AND p.kind='product' ORDER BY p.id, v.sort LIMIT 500`, params);
}

async function adjustStock(u, variantId, { delta, set, reason, threshold }) {
  const r = await tx(async t => {
    const row = await t.one(`SELECT i.*, p.brand_id, v.sku FROM inventory i JOIN variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id WHERE i.variant_id=$1 FOR UPDATE OF i`, [variantId]);
    if (!row) fail(404, 'Variant not found');
    if (isBrand(u) && row.brand_id !== u.brand_id) fail(403, 'Not your product');
    let d = 0;
    if (set !== undefined && set !== null && set !== '') { const s = V.int(set, 0, 1e6); if (s === null) fail(400, 'Invalid stock'); d = s - row.on_hand; }
    else { d = V.int(delta, -1e6, 1e6); if (d === null) fail(400, 'Invalid change'); }
    if (row.on_hand + d < row.reserved) fail(409, `Can't go below ${row.reserved} — that many are held in open checkouts`);
    const th = threshold !== undefined && threshold !== '' ? V.int(threshold, 0, 1e4) : row.low_stock_threshold;
    const up = await t.one('UPDATE inventory SET on_hand = on_hand + $2, low_stock_threshold=$3, updated_at=now() WHERE variant_id=$1 RETURNING *', [variantId, d, th]);
    if (d) await t.q(`INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, ref, actor) VALUES ($1,$2,'ADJUST',$3,$4)`, [variantId, d, V.str(reason, 120) || null, u.id]);
    await audit(t, { action: 'INVENTORY_ADJUSTED', entityType: 'VARIANT', entityId: row.sku, before: { on_hand: row.on_hand }, after: { on_hand: up.on_hand, reason } });
    return up;
  });
  catalog.invalidate();
  return r;
}

async function movements(u, variantId) {
  return db.all('SELECT * FROM inventory_movements WHERE variant_id=$1 ORDER BY created_at DESC LIMIT 100', [variantId]);
}

async function products(u) {
  return db.all(`SELECT p.id, p.slug, p.kind, p.world, p.name, p.category, p.price_paise / 100.0 AS price, p.mrp_paise / 100.0 AS mrp, p.tag, p.hsn, p.gst_rate, p.returnable, p.is_active, b.name AS brand, p.brand_id, p.imgs
    FROM products p JOIN brands b ON b.id=p.brand_id ${isBrand(u) ? 'WHERE p.brand_id=' + (+u.brand_id) : ''} ORDER BY p.kind, p.id`);
}

async function updateProduct(u, id, b) {
  const p = await db.one('SELECT * FROM products WHERE id=$1', [id]);
  if (!p) fail(404, 'Product not found');
  if (isBrand(u) && p.brand_id !== u.brand_id) fail(403, 'Not your product');
  const f = {};
  if (b.name !== undefined) f.name = V.str(b.name, 120) || p.name;
  if (b.price !== undefined) { const v = Math.round(+b.price * 100); if (!(v >= 0)) fail(400, 'Invalid price'); f.price_paise = v; }
  if (b.mrp !== undefined) f.mrp_paise = b.mrp === '' || b.mrp === null ? null : Math.round(+b.mrp * 100);
  if (b.tag !== undefined) f.tag = V.str(b.tag, 30) || null;
  if (b.description !== undefined) f.description = V.str(b.description, 2000);
  if (b.hsn !== undefined) f.hsn = V.str(b.hsn, 12) || null;
  if (b.gst_rate !== undefined) f.gst_rate = Math.max(0, Math.min(28, +b.gst_rate || 0));
  if (b.returnable !== undefined) f.returnable = !!b.returnable;
  if (b.is_active !== undefined) f.is_active = !!b.is_active;
  if (b.imgs !== undefined) f.imgs = JSON.stringify((Array.isArray(b.imgs) ? b.imgs : String(b.imgs).split(/\s*,\s*|\n/)).map(s => V.str(s, 300)).filter(s => /^(\/img\/|https:\/\/)/.test(s)).slice(0, 8));
  const keys = Object.keys(f);
  if (!keys.length) return p;
  if (f.mrp_paise !== undefined && f.mrp_paise !== null && f.mrp_paise < (f.price_paise ?? p.price_paise)) fail(400, 'MRP must be at least the selling price');
  const up = await db.one(`UPDATE products SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...keys.map(k => f[k])]);
  await audit(db, { action: 'PRODUCT_UPDATED', entityType: 'PRODUCT', entityId: id, before: Object.fromEntries(keys.map(k => [k, p[k]])), after: f });
  catalog.invalidate();
  return up;
}

async function createProduct(u, b) {
  const brandId = isBrand(u) ? u.brand_id : V.int(b.brand_id, 1, 1e6);
  const brand = brandId && await db.one('SELECT * FROM brands WHERE id=$1', [brandId]);
  if (!brand) fail(400, 'Choose a brand');
  const name = V.str(b.name, 120); if (!name) fail(400, 'Name is required');
  const price = Math.round(+b.price * 100); if (!(price > 0)) fail(400, 'Price is required');
  const world = ['fit', 'glow'].includes(b.world) ? b.world : brand.world === 'glow' ? 'glow' : 'fit';
  const sizes = String(b.sizes || '').split(',').map(s => V.str(s, 20)).filter(Boolean);
  const stock = V.int(b.stock || 0, 0, 1e6) || 0;
  const imgs = String(b.imgs || '').split(/\s*,\s*|\n/).map(s => V.str(s, 300)).filter(s => /^(\/img\/|https:\/\/)/.test(s)).slice(0, 8);
  const r = await tx(async t => {
    const id = (await t.one(`SELECT GREATEST(1000, COALESCE(max(id),0)) + 1 AS id FROM products WHERE id >= 1000`)).id;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + id;
    const p = await t.one(`INSERT INTO products (id, slug, kind, world, brand_id, name, category, color, hex, price_paise, tag, imgs, description, returnable, hsn, gst_rate)
      VALUES ($1,$2,'product',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [id, slug, world, brand.id, name, V.str(b.category, 40) || 'New', V.str(b.color, 40) || null, /^#[0-9a-f]{6}$/i.test(b.hex || '') ? b.hex : '#cccccc', price, V.str(b.tag, 30) || 'New',
        JSON.stringify(imgs), V.str(b.description, 2000), world === 'fit', V.str(b.hsn, 12) || null, Math.max(0, Math.min(28, +b.gst_rate || 18))]);
    for (const [i, size] of (sizes.length ? sizes : [null]).entries()) {
      const v = await t.one('INSERT INTO variants (product_id, sku, size, weight_grams, sort) VALUES ($1,$2,$3,$4,$5) RETURNING id', [id, `FG-${id}${size ? '-' + size.replace(/\s+/g, '') : ''}`, size, V.int(b.weight, 1, 50000) || 400, i]);
      await t.q('INSERT INTO inventory (variant_id, on_hand) VALUES ($1,$2)', [v.id, stock]);
      if (stock) await t.q(`INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, actor) VALUES ($1,$2,'ADJUST',$3)`, [v.id, stock, u.id]);
    }
    await audit(t, { action: 'PRODUCT_CREATED', entityType: 'PRODUCT', entityId: id, after: { name, price, sizes, stock } });
    return p;
  });
  catalog.invalidate();
  return r;
}

// ───────────── coupons ─────────────
const coupons = () => db.all('SELECT * FROM coupons ORDER BY created_at DESC');
async function saveCoupon(u, b) {
  const code = V.str(b.code, 30).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) fail(400, 'Code required');
  if (!['pct', 'flat', 'ship'].includes(b.type)) fail(400, 'Type must be pct, flat or ship');
  const value = V.int(b.value || 0, 0, b.type === 'pct' ? 90 : 100000); if (value === null) fail(400, 'Invalid value');
  const vals = [code, b.type, value, Math.round((+b.min || 0) * 100), ['fit', 'glow'].includes(b.world) ? b.world : null, !!b.student, V.str(b.label, 80) || code,
    b.max_uses ? V.int(b.max_uses, 1, 1e7) : null, b.per_user_limit ? V.int(b.per_user_limit, 1, 100) : null, b.starts_at || null, b.ends_at || null, b.is_active !== false, b.is_public !== false];
  const r = await db.one(`INSERT INTO coupons (code, type, value, min_paise, world, student, label, max_uses, per_user_limit, starts_at, ends_at, is_active, is_public)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    ON CONFLICT (code) DO UPDATE SET type=EXCLUDED.type, value=EXCLUDED.value, min_paise=EXCLUDED.min_paise, world=EXCLUDED.world, student=EXCLUDED.student, label=EXCLUDED.label,
      max_uses=EXCLUDED.max_uses, per_user_limit=EXCLUDED.per_user_limit, starts_at=EXCLUDED.starts_at, ends_at=EXCLUDED.ends_at, is_active=EXCLUDED.is_active, is_public=EXCLUDED.is_public RETURNING *`, vals);
  await audit(db, { action: 'COUPON_SAVED', entityType: 'COUPON', entityId: code, after: r });
  return r;
}

// ───────────── returns / messages / jobs / webhooks / audit ─────────────
async function returnsList(u, q) {
  const st = q.get('status');
  return db.all(`SELECT r.*, o.number AS order_number, o.address->>'name' AS customer,
      (SELECT json_agg(json_build_object('name', oi.name, 'size', oi.size, 'qty', ri.qty, 'brand_id', oi.brand_id)) FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id WHERE ri.return_id=r.id) AS items
    FROM returns r JOIN orders o ON o.id=r.order_id
    WHERE ${st ? 'r.status=$1' : `r.status NOT IN ('REFUNDED','CANCELLED','REJECTED')`}
    ${isBrand(u) ? `AND EXISTS (SELECT 1 FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id WHERE ri.return_id=r.id AND oi.brand_id=${+u.brand_id})` : ''}
    ORDER BY r.created_at DESC LIMIT 200`, st ? [st] : []).then(rows => rows.map(r => ({ ...r, refund: rupees(r.refund_paise) })));
}

const notifications = q => db.all(`SELECT n.*, o.number FROM notifications n LEFT JOIN orders o ON o.id=n.order_id WHERE ${q.get('all') ? 'TRUE' : `n.status IN ('FAILED','DEAD')`} ORDER BY n.updated_at DESC LIMIT 200`);
async function replayNotification(id) {
  const n = await db.one(`UPDATE notifications SET status='QUEUED', last_error=NULL, updated_at=now() WHERE id=$1 AND status IN ('FAILED','DEAD') RETURNING id`, [id]);
  if (!n) fail(409, 'Only failed messages can be re-sent');
  await queue.enqueue(db, 'notify.send', { id }, { dedupKey: `notify:${id}:replay:${Date.now()}` });
  await audit(db, { action: 'NOTIFICATION_REPLAYED', entityType: 'NOTIFICATION', entityId: id });
  return { ok: true };
}
const jobs = q => db.all(`SELECT * FROM jobs WHERE status=$1 ORDER BY updated_at DESC LIMIT 200`, [q.get('status') || 'DEAD']);
async function replayJob(id) {
  if (!(await queue.replay(+id))) fail(409, 'Only dead jobs can be replayed');
  await audit(db, { action: 'JOB_REPLAYED', entityType: 'JOB', entityId: id });
  return { ok: true };
}
const webhooks = q => db.all(`SELECT id, source, event_id, event_type, signature_ok, status, error, received_at, processed_at FROM webhook_events ${q.get('problems') ? `WHERE status IN ('FAILED','REJECTED')` : ''} ORDER BY received_at DESC LIMIT 200`);
async function auditLog(q) {
  const params = [], where = ['TRUE'];
  for (const [k, col] of [['entity', 'entity_id'], ['action', 'action'], ['actor', 'actor_id']]) if (q.get(k)) { params.push(q.get(k)); where.push(`${col}=$${params.length}`); }
  return db.all(`SELECT * FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 300`, params);
}

// ───────────── users & brands ─────────────
async function users(q) {
  const s = q.get('q');
  const params = s ? ['%' + s.slice(0, 60).replace(/[%_]/g, '') + '%'] : [];
  return db.all(`SELECT u.id, u.name, u.email, u.phone, u.role, u.brand_id, b.name AS brand, u.is_active, u.created_at, u.email_verified_at IS NOT NULL AS email_verified,
      (SELECT count(*) FROM orders o WHERE o.user_id=u.id AND o.status IN ${PAID})::int AS orders
    FROM users u LEFT JOIN brands b ON b.id=u.brand_id ${s ? 'WHERE u.email ILIKE $1 OR u.phone ILIKE $1 OR u.name ILIKE $1' : ''} ORDER BY u.created_at DESC LIMIT 200`, params);
}
async function setUser(actor, id, b) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [id]);
  if (!u) fail(404, 'User not found');
  if (u.id === actor.id && (b.role && b.role !== 'ADMIN' || b.is_active === false)) fail(400, "You can't remove your own admin access");
  const role = b.role ? (['CUSTOMER', 'BRAND_PARTNER', 'OPS', 'ADMIN'].includes(b.role) ? b.role : fail(400, 'Invalid role')) : u.role;
  const brandId = role === 'BRAND_PARTNER' ? (V.int(b.brand_id ?? u.brand_id, 1, 1e6) || fail(400, 'Choose the brand for this partner')) : null;
  const active = b.is_active === undefined ? u.is_active : !!b.is_active;
  const up = await db.one('UPDATE users SET role=$2, brand_id=$3, is_active=$4, updated_at=now() WHERE id=$1 RETURNING id, name, email, role, brand_id, is_active', [id, role, brandId, active]);
  if (!active || role !== u.role) await db.q('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
  await audit(db, { action: 'USER_UPDATED', entityType: 'USER', entityId: id, before: { role: u.role, brand_id: u.brand_id, is_active: u.is_active }, after: { role, brand_id: brandId, is_active: active } });
  return up;
}
const brands = () => db.all('SELECT * FROM brands ORDER BY id');
async function saveBrand(b) {
  const id = b.id ? V.int(b.id, 1, 1e6) : null;
  const name = V.str(b.name, 80);
  const vals = [name, name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), ['fit', 'glow', 'figlo'].includes(b.world) ? b.world : 'fit', V.int(b.sla_dispatch_hours || 48, 1, 720) || 48, V.str(b.pickup_location, 60) || config.shiprocket.defaultPickup, V.email(b.contact_email), b.is_active !== false];
  if (!name) fail(400, 'Brand name required');
  const r = id
    ? await db.one('UPDATE brands SET name=$2, slug=$3, world=$4, sla_dispatch_hours=$5, pickup_location=$6, contact_email=$7, is_active=$8 WHERE id=$1 RETURNING *', [id, ...vals])
    : await db.one('INSERT INTO brands (name, slug, world, sla_dispatch_hours, pickup_location, contact_email, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', vals);
  await audit(db, { action: 'BRAND_SAVED', entityType: 'BRAND', entityId: r.id, after: r });
  catalog.invalidate();
  return r;
}

async function exportOrdersCsv(u, q) {
  const from = q.get('from') || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const to = q.get('to') || new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const rows = await db.all(`SELECT o.number, o.status, o.placed_at, o.confirmed_at, o.address->>'name' AS customer, o.address->>'city' AS city, o.address->>'state' AS state, o.address->>'pin' AS pin,
      oi.name AS item, oi.size, oi.sku, b.name AS brand, oi.qty, oi.unit_paise, oi.line_paise, oi.discount_paise, oi.returned_qty, o.shipping_paise, o.total_paise, o.coupon
    FROM orders o JOIN order_items oi ON oi.order_id=o.id JOIN brands b ON b.id=oi.brand_id
    WHERE o.status IN ${PAID.replace(')', ",'CANCELLED')")} AND o.placed_at >= $1::date AND o.placed_at < $2::date ${isBrand(u) ? 'AND oi.brand_id=' + (+u.brand_id) : ''} ORDER BY o.placed_at`, [from, to]);
  const cols = ['number', 'status', 'placed_at', 'confirmed_at', 'customer', 'city', 'state', 'pin', 'item', 'size', 'sku', 'brand', 'qty', 'unit_paise', 'line_paise', 'discount_paise', 'returned_qty', 'shipping_paise', 'total_paise', 'coupon'];
  const cell = v => { const s = v instanceof Date ? v.toISOString() : String(v ?? ''); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"' : s; };
  return [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n');
}

module.exports = { dashboard, listOrders, orderAdmin, inventory, adjustStock, movements, products, updateProduct, createProduct, coupons, saveCoupon, returnsList, notifications, replayNotification, jobs, replayJob, webhooks, auditLog, users, setUser, brands, saveBrand, exportOrdersCsv, isBrand };
