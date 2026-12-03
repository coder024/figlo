// Catalogue, reviews, wishlist, follows and forms — PostgreSQL-backed, with a short in-memory cache for listing pages.
'use strict';
const crypto = require('crypto');
const D = require('../data');
const { db } = require('../db');
const { fail, V } = require('../lib/http');
const { audit } = require('../lib/audit');

const rupees = p => Math.round(p) / 100;
let cache = { at: 0, list: null };
const invalidate = () => { cache = { at: 0, list: null }; };

const PRODUCT_SQL = `
  SELECT p.*, b.name AS brand,
    COALESCE(json_agg(json_build_object('size', v.size, 'available', CASE WHEN v.track_inventory THEN GREATEST(0, i.on_hand - i.reserved) ELSE 999 END) ORDER BY v.sort)
      FILTER (WHERE v.id IS NOT NULL AND v.is_active), '[]') AS variants,
    (SELECT json_build_object('count', count(*), 'avg', COALESCE(round(avg(r.rating)::numeric, 1), 0), 'fit', COALESCE(round(avg(r.fit)::numeric, 2), .5),
            'sample', bool_or(r.sample), 'dist', json_build_array(count(*) FILTER (WHERE rating=5), count(*) FILTER (WHERE rating=4), count(*) FILTER (WHERE rating=3), count(*) FILTER (WHERE rating=2), count(*) FILTER (WHERE rating=1)))
     FROM reviews r WHERE r.product_id=p.id AND r.is_visible) AS rating
  FROM products p JOIN brands b ON b.id=p.brand_id
  LEFT JOIN variants v ON v.product_id=p.id LEFT JOIN inventory i ON i.variant_id=v.id
  WHERE p.kind='product' AND p.is_active %WHERE%
  GROUP BY p.id, b.name ORDER BY p.id`;

function shape(p) {
  const vs = p.variants || [];
  const sized = vs.some(v => v.size);
  const rating = p.rating || { count: 0, avg: 0, fit: 0.5, dist: [0, 0, 0, 0, 0], sample: false };
  return {
    id: p.id, slug: p.slug, world: p.world, brand: p.brand, name: p.name, color: p.color, hex: p.hex, price: rupees(p.price_paise),
    mrp: p.mrp_paise ? rupees(p.mrp_paise) : null, cat: p.category, tag: p.tag, fabric: p.fabric, imgs: p.imgs, desc: p.description, feel: p.feel, fit: p.fit,
    sizes: sized ? vs.map(v => v.size) : null,
    stock: sized ? Object.fromEntries(vs.map(v => [v.size, v.available])) : { one: vs[0] ? vs[0].available : 0 },
    soldOut: vs.length ? vs.every(v => v.available <= 0) : true,
    returnable: p.returnable,
    rating: { count: +rating.count, avg: +rating.avg, fit: +rating.fit, dist: rating.dist, sample: !!rating.sample },
  };
}

async function allProducts() {
  if (cache.list && Date.now() - cache.at < 30e3) return cache.list;
  const rows = await db.all(PRODUCT_SQL.replace('%WHERE%', ''));
  cache = { at: Date.now(), list: rows.map(shape) };
  return cache.list;
}

async function listProducts(q) {
  let r = (await allProducts()).slice();
  const g = k => q.get(k);
  if (g('world')) r = r.filter(p => p.world === g('world'));
  if (g('cat')) r = r.filter(p => p.cat === g('cat'));
  if (g('brand')) r = r.filter(p => p.brand === g('brand'));
  if (g('q')) { const t = g('q').toLowerCase().slice(0, 60); r = r.filter(p => (p.name + ' ' + p.brand + ' ' + p.cat + ' ' + (p.color || '')).toLowerCase().includes(t)); }
  if (g('max')) r = r.filter(p => p.price <= +g('max'));
  if (g('tag')) r = r.filter(p => p.tag);
  if (g('instock')) r = r.filter(p => !p.soldOut);
  const sort = g('sort');
  if (sort === 'low') r.sort((a, b) => a.price - b.price);
  if (sort === 'high') r.sort((a, b) => b.price - a.price);
  if (sort === 'rating') r.sort((a, b) => b.rating.avg - a.rating.avg);
  return r;
}

async function getProduct(slug) {
  const all = await allProducts();
  const p = all.find(x => x.slug === slug);
  if (!p) fail(404, 'Not found');
  const related = all.filter(x => x.world === p.world && x.id !== p.id).slice(0, 8);
  const looks = [...new Set(D.looks.filter(l => l.spots.some(s => s.p === p.id)).concat(D.looks))].slice(0, 8);
  return { ...p, related, fabricInfo: D.fabrics, looks };
}

async function content() {
  const svc = await db.all(`SELECT id, name, price_paise, is_active, kind, meta, category FROM products WHERE kind IN ('service','event')`);
  const byId = new Map(svc.map(s => [s.id, s]));
  const live = (list, kind) => list.filter(x => { const s = byId.get(x.id); return !s || s.is_active; }).map(x => { const s = byId.get(x.id); return s ? { ...x, price: rupees(s.price_paise) } : x; });
  const coupons = await db.all(`SELECT code, label FROM coupons WHERE is_active AND is_public AND (ends_at IS NULL OR ends_at > now()) ORDER BY code`);
  return { looks: D.looks, fabrics: D.fabrics, mags: D.mags, publications: D.publications, trainers: D.trainers, services: live(D.services, 'service'), events: live(D.events, 'event'), campus: D.campus, coupons, tags: D.TAGS };
}

// ───────────── reviews ─────────────
async function listReviews(productId, q) {
  const sort = { low: 'rating ASC, created_at DESC', new: 'created_at DESC', helpful: 'up DESC, created_at DESC' }[q.get('sort')] || 'rating DESC, created_at DESC';
  const params = [productId];
  let where = 'product_id=$1 AND is_visible';
  if (q.get('tag')) { params.push(JSON.stringify([q.get('tag')])); where += ` AND tags @> $${params.length}::jsonb`; }
  if (q.get('rating')) { params.push(+q.get('rating')); where += ` AND rating=$${params.length}`; }
  if (q.get('q')) { params.push('%' + q.get('q').slice(0, 60).replace(/[%_]/g, '') + '%'); where += ` AND (title ILIKE $${params.length} OR body ILIKE $${params.length})`; }
  const page = Math.max(1, Math.min(50, +q.get('page') || 1));
  const total = await db.one(`SELECT count(*)::int AS n FROM reviews WHERE ${where}`, params);
  const rows = await db.all(`SELECT * FROM reviews WHERE ${where} ORDER BY ${sort} LIMIT ${page * 5}`, params);
  const p = (await allProducts()).find(x => x.id === productId);
  return {
    total: total.n, summary: p ? p.rating : { count: 0, avg: 0, fit: 0.5, dist: [0, 0, 0, 0, 0] },
    items: rows.map(r => ({ id: r.id, pid: r.product_id, name: r.name, rating: r.rating, title: r.title, body: r.body, tags: r.tags, fit: +r.fit, verified: r.verified, sample: r.sample, up: r.up, down: r.down, at: new Date(r.created_at).toISOString().slice(0, 10) })),
  };
}

async function addReview(user, productId, b) {
  const p = await db.one(`SELECT id FROM products WHERE id=$1 AND kind='product'`, [productId]);
  if (!p) fail(404, 'Not found');
  const rating = V.int(Math.round(+b.rating), 1, 5);
  if (!rating) fail(400, 'Choose a star rating');
  const body = V.str(b.body, 1200);
  if (body.length < 10) fail(400, 'Tell us a little more (10+ characters)');
  const bought = await db.one(`SELECT 1 FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.user_id=$1 AND oi.product_id=$2 AND o.status IN ('CONFIRMED','PROCESSING','PARTIALLY_SHIPPED','SHIPPED','DELIVERED') LIMIT 1`, [user.id, productId]);
  const tags = (Array.isArray(b.tags) ? b.tags : []).filter(t => D.TAGS.includes(t)).slice(0, 8);
  try {
    const r = await db.one(`INSERT INTO reviews (id, product_id, user_id, name, rating, title, body, tags, fit, verified) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      ['u' + crypto.randomBytes(6).toString('hex'), productId, user.id, (user.name || 'FIGLO member').split(' ')[0], rating, V.str(b.title, 80) || 'Review', body, JSON.stringify(tags), Math.min(1, Math.max(0, +b.fit || 0.5)), !!bought]);
    invalidate();
    return { ...r, pid: r.product_id, at: new Date(r.created_at).toISOString().slice(0, 10) };
  } catch (err) {
    if (err.code === '23505') fail(409, 'You have already reviewed this product');
    throw err;
  }
}

async function voteReview(reviewId, voter, dir) {
  const d = dir === 'down' ? 'down' : 'up';
  const r = await db.q(`INSERT INTO review_votes (review_id, voter, dir) SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM reviews WHERE id=$1) ON CONFLICT DO NOTHING`, [reviewId, voter, d]);
  if (!r.rowCount) fail(409, 'You already voted on this review');
  await db.q(`UPDATE reviews SET ${d}=${d}+1 WHERE id=$1`, [reviewId]);
  return { ok: true };
}

// ───────────── wishlist / follows / forms ─────────────
const wishlist = async uid => (await db.all('SELECT product_id FROM wishlist WHERE user_id=$1 ORDER BY created_at', [uid])).map(r => r.product_id);
const follows = async uid => (await db.all('SELECT name FROM follows WHERE user_id=$1 ORDER BY name', [uid])).map(r => r.name);

async function toggleWish(uid, productId) {
  const id = V.int(productId, 1, 1e9);
  if (!id) fail(400, 'Invalid product');
  const del = await db.q('DELETE FROM wishlist WHERE user_id=$1 AND product_id=$2', [uid, id]);
  if (!del.rowCount) await db.q('INSERT INTO wishlist (user_id, product_id) SELECT $1,$2 WHERE EXISTS (SELECT 1 FROM products WHERE id=$2) ON CONFLICT DO NOTHING', [uid, id]);
  return wishlist(uid);
}
async function toggleFollow(uid, name) {
  const n = V.str(name, 60);
  if (!n) fail(400, 'Invalid name');
  const del = await db.q('DELETE FROM follows WHERE user_id=$1 AND name=$2', [uid, n]);
  if (!del.rowCount) await db.q('INSERT INTO follows (user_id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [uid, n]);
  return follows(uid);
}

const FORM_TYPES = ['newsletter', 'club', 'partner', 'campus', 'pageant'];
async function submitForm(type, b) {
  if (!FORM_TYPES.includes(type)) fail(404, 'Unknown form');
  const email = V.email(b.email);
  if (!email) fail(400, 'Please enter a valid email');
  const r = await db.q(`INSERT INTO form_submissions (type, email, ref, name, org, city, msg) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (type, email, ref) DO NOTHING`,
    [type, email, V.str(b.ref, 60), V.str(b.name, 80), V.str(b.org, 120), V.str(b.city, 60), V.str(b.msg, 1000)]);
  if (r.rowCount) await audit(db, { action: 'FORM_SUBMITTED', entityType: 'FORM', entityId: type, after: { email } });
  return { ok: true, dup: !r.rowCount };
}

module.exports = { allProducts, listProducts, getProduct, content, listReviews, addReview, voteReview, wishlist, follows, toggleWish, toggleFollow, submitForm, invalidate, shape };
