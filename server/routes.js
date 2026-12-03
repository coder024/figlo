// All HTTP endpoints. Handlers receive ctx and return a JSON-able value (or call ctx.html / ctx.redirect / ctx.text).
'use strict';
const config = require('./config');
const D = require('./data');
const { db, tx } = require('./db');
const log = require('./lib/log');
const { audit } = require('./lib/audit');
const { captureException, apiHealth } = require('./lib/alerts');
const { createRouter, fail, rateLimit, V } = require('./lib/http');
const razorpay = require('./providers/razorpay');
const whatsapp = require('./providers/whatsapp');
const sr = require('./providers/shiprocket');
const auth = require('./services/auth');
const orders = require('./services/orders');
const shipping = require('./services/shipping');
const returns = require('./services/returns');
const refunds = require('./services/refunds');
const notifyS = require('./services/notify');
const catalog = require('./services/catalog');
const views = require('./services/views');
const admin = require('./services/admin');
const watchdog = require('./services/watchdog');
const tickets = require('./services/tickets');

const r = createRouter();
const needUser = ctx => ctx.user || fail(401, 'Please sign in', 'AUTH_REQUIRED');
const needStaff = (ctx, roles = ['ADMIN', 'OPS', 'BRAND_PARTNER']) => {
  const u = needUser(ctx);
  if (!roles.includes(u.role)) fail(403, 'You do not have access to this', 'FORBIDDEN');
  log.ctx().staff = true;
  return u;
};
const ADMIN = ['ADMIN'], OPS = ['ADMIN', 'OPS'], STAFF = ['ADMIN', 'OPS', 'BRAND_PARTNER'];

async function signedIn(ctx, user, extra = {}) {
  const s = await auth.createSession(user, { client: ctx.isApp ? 'app' : 'web', ua: ctx.ua, ip: ctx.ip });
  await orders.mergeCarts(ctx.guestOwner, 'u:' + user.id);
  if (!ctx.isApp) ctx.setCookie('fg_s', s.token, s.maxAge);
  return { user: auth.publicUser(user, { wishlist: await catalog.wishlist(user.id), follows: await catalog.follows(user.id) }), ...(ctx.isApp ? { token: s.token } : {}), ...extra };
}

// ───────────── system ─────────────
r.get('/health', () => ({ ok: true, release: config.release }));
r.get('/ready', async () => {
  const t = Date.now();
  await db.one('SELECT 1 AS ok');
  const m = await db.one(`SELECT count(*)::int AS n FROM schema_migrations`);
  return { ok: true, dbMs: Date.now() - t, migrations: m.n, release: config.release };
});
r.post('/api/client-errors', async ctx => {
  rateLimit('client-errors', ctx.ip, 20, 10 * 60e3);
  const b = ctx.body || {};
  const err = Object.assign(new Error(V.str(b.message, 500) || 'Client error'), { name: V.str(b.name, 60) || 'ClientError', stack: V.str(b.stack, 4000) });
  captureException(err, { source: 'browser', platform: 'javascript', url: V.str(b.url, 300), ua: ctx.ua });
  return { ok: true };
});

// ───────────── config & content ─────────────
r.get('/api/config', () => ({
  mapsKey: config.google.mapsKey, razorpay: config.has.razorpay, demoPayments: !config.has.razorpay && config.commerce.demoPayments, unsplash: !!config.unsplashKey,
  shipping: { free_over: config.commerce.freeShippingOverPaise / 100, fee: config.commerce.shippingFeePaise / 100 },
  googleClientId: config.google.clientIds[0] || '', otp: true, holdMinutes: config.commerce.holdMinutes, returnWindowDays: config.commerce.returnWindowDays,
  founderPhoto: require('fs').existsSync(require('path').join(config.root, 'public/img/founder.webp')), support: { email: config.business.supportEmail, phone: config.business.supportPhone },
  legal: (({ legalName, cin, gstin, address, state, supportEmail, helloEmail, partnershipsEmail, grievanceEmail, founderEmail, supportPhone, supportHours, grievanceOfficer, grievanceDesignation, policyDate, returnPickupFee }) => ({ legalName, cin, gstin, address, state, supportEmail, helloEmail, partnershipsEmail, grievanceEmail, founderEmail, supportPhone, supportHours, grievanceOfficer, grievanceDesignation, policyDate, returnPickupFee }))(config.business),
}));
r.get('/api/content', () => catalog.content());

// ───────────── auth ─────────────
r.post('/api/auth/signup', async ctx => {
  rateLimit('signup', ctx.ip, 10, 60 * 60e3);
  const u = await auth.signup(ctx.body);
  auth.sendVerifyEmail(u).catch(() => {});
  return signedIn(ctx, u);
});
r.post('/api/auth/login', async ctx => signedIn(ctx, await auth.login(ctx.body, ctx.ip)));
r.post('/api/auth/otp/send', async ctx => auth.sendOtp(ctx.body.phone, ctx.ip));
r.post('/api/auth/otp/verify', async ctx => {
  rateLimit('otp-verify', ctx.ip, 30, 15 * 60e3);
  const res = await auth.verifyOtp(ctx.body.phone, ctx.body.code, ctx.user, ctx.body.consent);
  if (ctx.user) return { user: auth.publicUser(res.user), linked: true };
  return signedIn(ctx, res.user, { created: !!res.created });
});
r.post('/api/auth/google', async ctx => {
  rateLimit('google', ctx.ip, 30, 15 * 60e3);
  const res = await auth.googleSignIn(ctx.body.credential, ctx.user, ctx.body.consent);
  if (ctx.user) return { user: auth.publicUser(res.user), linked: true };
  return signedIn(ctx, res.user, { created: !!res.created });
});
r.post('/api/auth/logout', async ctx => {
  if (ctx.token) await auth.revokeSession(ctx.token);
  ctx.setCookie('fg_s', '', 0);
  return { ok: true };
});
r.post('/api/auth/logout-all', async ctx => {
  const u = needUser(ctx);
  await auth.revokeAll(u.id);
  await audit(db, { action: 'AUTH_LOGOUT_ALL', entityType: 'USER', entityId: u.id });
  ctx.setCookie('fg_s', '', 0);
  return { ok: true };
});
r.post('/api/auth/password', async ctx => { await auth.changePassword(needUser(ctx), ctx.body); return { ok: true }; });
r.post('/api/auth/verify-email/send', async ctx => auth.sendVerifyEmail(needUser(ctx)));
r.get('/api/auth/verify-email', async ctx => {
  const ok = await auth.confirmEmail({ u: ctx.query.get('u'), e: ctx.query.get('e'), t: ctx.query.get('t') });
  return ctx.redirect(ok ? '/account?verified=1' : '/account?verified=0');
});

// ───────────── me ─────────────
r.get('/api/me', async ctx => {
  if (!ctx.user) return { user: null, orders: [] };
  const [w, f, o] = await Promise.all([catalog.wishlist(ctx.user.id), catalog.follows(ctx.user.id), views.listOrders(ctx.user.id)]);
  return { user: auth.publicUser(ctx.user, { wishlist: w, follows: f }), orders: o };
});
r.post('/api/me', async ctx => {
  const u = await auth.updateProfile(needUser(ctx), ctx.body);
  if (ctx.body.email !== undefined && u.email && !u.email_verified_at) auth.sendVerifyEmail(u).catch(() => {});
  return { user: auth.publicUser(u, { wishlist: await catalog.wishlist(u.id), follows: await catalog.follows(u.id) }) };
});
// Grievances & data-principal requests (public form; signed-in users get their details pre-filled)
r.post('/api/tickets', ctx => { rateLimit('tickets', ctx.ip, 8, 60 * 60e3); return tickets.create(ctx.user, ctx.body); });
r.get('/api/me/sessions', async ctx => db.all(`SELECT id, client, user_agent, ip, created_at, last_seen_at FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [needUser(ctx).id]));

// ───────────── catalogue ─────────────
r.get('/api/products', ctx => catalog.listProducts(ctx.query));
r.get('/api/products/:slug', ctx => catalog.getProduct(ctx.params.slug));
r.get('/api/products/:id/reviews', ctx => catalog.listReviews(+ctx.params.id, ctx.query));
r.post('/api/products/:id/reviews', async ctx => { rateLimit('review', ctx.ip, 10, 60 * 60e3); return catalog.addReview(needUser(ctx), +ctx.params.id, ctx.body); });
r.post('/api/reviews/:id/vote', ctx => catalog.voteReview(V.str(ctx.params.id, 40), ctx.user ? ctx.user.id : ctx.guestOwner, ctx.body.dir));
r.post('/api/wishlist', async ctx => ({ wishlist: await catalog.toggleWish(needUser(ctx).id, ctx.body.id) }));
r.post('/api/follow', async ctx => ({ follows: await catalog.toggleFollow(needUser(ctx).id, ctx.body.name) }));
r.post('/api/forms/:type', ctx => { rateLimit('forms', ctx.ip, 15, 60 * 60e3); return catalog.submitForm(ctx.params.type, ctx.body); });

// ───────────── cart & checkout ─────────────
r.get('/api/cart', ctx => orders.getCart(ctx.owner, ctx.user));
r.post('/api/cart', ctx => { rateLimit('cart', ctx.ip, 120, 60e3); return orders.updateCart(ctx.owner, ctx.user, ctx.body); });
r.post('/api/cart/coupon', ctx => { rateLimit('coupon', ctx.ip, 30, 10 * 60e3); return orders.setCoupon(ctx.owner, ctx.user, ctx.body.code); });
r.post('/api/checkout', async ctx => {
  const u = needUser(ctx);
  rateLimit('checkout', u.id, 20, 10 * 60e3);
  return orders.checkout(u, { ...ctx.body, idempotencyKey: ctx.body.idempotencyKey || ctx.req.headers['idempotency-key'] });
});
r.post('/api/checkout/verify', async ctx => orders.verifyCheckout(needUser(ctx), ctx.body));

// ───────────── my orders ─────────────
r.get('/api/orders', ctx => views.listOrders(needUser(ctx).id));
r.get('/api/orders/:number', ctx => views.orderDetail(needUser(ctx).id, ctx.params.number));
r.post('/api/orders/:number/pay', ctx => orders.resumePayment(needUser(ctx), ctx.params.number));
r.post('/api/orders/:number/cancel', async ctx => {
  const u = needUser(ctx);
  const o = await db.one('SELECT id FROM orders WHERE number=$1 AND user_id=$2', [ctx.params.number, u.id]);
  if (!o) fail(404, 'Order not found');
  await orders.cancelOrder({ orderId: o.id, reason: 'Cancelled by customer' + (ctx.body.reason ? ': ' + V.str(ctx.body.reason, 200) : ''), actor: u.id, byCustomer: true });
  return views.orderDetail(u.id, ctx.params.number);
});
r.post('/api/orders/:number/returns', async ctx => {
  const u = needUser(ctx);
  rateLimit('returns', u.id, 10, 60 * 60e3);
  await returns.requestReturn(u, ctx.params.number, ctx.body);
  return views.orderDetail(u.id, ctx.params.number);
});
r.post('/api/returns/:number/cancel', async ctx => { const ret = await returns.cancelReturn(needUser(ctx), ctx.params.number); return { ok: true, status: ret.status }; });
r.get('/api/orders/:number/invoice', async ctx => ctx.html(await views.invoiceHtml(needUser(ctx).id, ctx.params.number)));
r.get('/api/track/:awb', ctx => { rateLimit('track', ctx.ip, 60, 10 * 60e3); return views.publicTracking(V.str(ctx.params.awb, 40)); });

// ───────────── gyms & photos (unchanged behaviour) ─────────────
const memo = new Map();
const cached = async (k, fn, ttl = 864e5) => { const c = memo.get(k); if (c && Date.now() - c.t < ttl) return c.v; const v = await fn(); memo.set(k, { v, t: Date.now() }); if (memo.size > 500) memo.delete(memo.keys().next().value); return v; };
r.get('/api/gyms', async ctx => {
  const s = ctx.query, state = V.str(s.get('state'), 40), cat = V.str(s.get('cat'), 40) || 'Gym', term = V.str(s.get('q'), 60);
  if (config.google.placesKey && config.google.livePlaces) {
    try {
      const items = await cached('pl:' + cat + term + state, async () => {
        const res = await fetch('https://places.googleapis.com/v1/places:searchText', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': config.google.placesKey, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.googleMapsUri,places.primaryTypeDisplayName' }, body: JSON.stringify({ textQuery: `${cat} ${term} in ${state || 'India'}`.replace(/\s+/g, ' '), maxResultCount: 20, languageCode: 'en', regionCode: 'IN' }) });
        const j = await res.json(); if (!res.ok) throw new Error(j.error ? j.error.message : 'places ' + res.status);
        return (j.places || []).map(p => ({ id: p.id, name: p.displayName && p.displayName.text, address: p.formattedAddress, lat: p.location.latitude, lng: p.location.longitude, rating: p.rating || 0, reviews: p.userRatingCount || 0, tags: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || 'Fitness', url: p.googleMapsUri, live: true })).sort((a, b) => b.rating - a.rating);
      });
      return { live: true, items };
    } catch (err) { log.warn('places_failed', { err: err.message }); }
  }
  let g = D.gyms;
  if (state) g = g.filter(x => x.state === state);
  if (cat !== 'Gym') g = g.filter(x => x.tags.toLowerCase().includes(cat.toLowerCase().split(' ')[0]));
  if (term) g = g.filter(x => (x.name + x.tags + x.city).toLowerCase().includes(term.toLowerCase()));
  return { live: false, items: g };
});
r.get('/api/photos', async ctx => {
  if (!config.unsplashKey) return [];
  const q = V.str(ctx.query.get('q'), 60) || 'fitness', n = Math.min(12, +ctx.query.get('n') || 6);
  try {
    return await cached('us:' + q + n, async () => {
      const res = await fetch(`https://api.unsplash.com/search/photos?per_page=${n}&orientation=portrait&content_filter=high&query=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(8000), headers: { Authorization: 'Client-ID ' + config.unsplashKey, 'Accept-Version': 'v1' } });
      const j = await res.json(); if (!res.ok) throw new Error('unsplash ' + res.status);
      return (j.results || []).map(p => { fetch(p.links.download_location, { headers: { Authorization: 'Client-ID ' + config.unsplashKey } }).catch(() => {});
        return { url: p.urls.regular, thumb: p.urls.small, alt: p.alt_description || q, credit: p.user.name, link: p.user.links.html + '?utm_source=figlo&utm_medium=referral' }; });
    });
  } catch (err) { log.warn('unsplash_failed', { err: err.message }); return []; }
});

// ───────────── webhooks (no cookies; verified by signature / token; always logged) ─────────────
async function logWebhook(source, eventId, type, ok, payload) {
  const row = await db.one(`INSERT INTO webhook_events (source, event_id, event_type, signature_ok, payload, status) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (source, event_id) DO UPDATE SET status='RECEIVED', error=NULL, payload=EXCLUDED.payload, received_at=now()
      WHERE webhook_events.status = 'FAILED' AND EXCLUDED.signature_ok
    RETURNING id`, [source, eventId, type, ok, JSON.stringify(payload || {}), ok ? 'RECEIVED' : 'REJECTED']);
  return row ? row.id : null; // null → duplicate of an event we already handled (a FAILED one is retried)
}
const finishWebhook = (id, status, error) => id && db.q('UPDATE webhook_events SET status=$2, error=$3, processed_at=now() WHERE id=$1', [id, status, error ? String(error).slice(0, 500) : null]);

r.post('/api/hooks/razorpay', { webhook: true }, async ctx => {
  const ok = razorpay.verifyWebhook(ctx.raw, ctx.req.headers['x-razorpay-signature']);
  const b = ok ? ctx.body : {};
  const eventId = String(ctx.req.headers['x-razorpay-event-id'] || '') || require('crypto').createHash('sha256').update(ctx.raw).digest('hex');
  const id = await logWebhook('RAZORPAY', eventId, ok ? b.event : 'unverified', ok, ok ? b : { note: 'signature failed', ip: ctx.ip });
  if (!ok) fail(401, 'Bad signature');
  if (!id) return { ok: true, duplicate: true };
  try {
    const pay = b.payload && b.payload.payment && b.payload.payment.entity;
    const ref = b.payload && b.payload.refund && b.payload.refund.entity;
    if ((b.event === 'payment.captured' || b.event === 'order.paid' || b.event === 'payment.authorized') && pay) {
      const res = await orders.applyRazorpayPayment(pay, 'webhook');
      await finishWebhook(id, res.status === 'UNKNOWN_ORDER' ? 'IGNORED' : 'PROCESSED', res.status);
    } else if (b.event === 'payment.failed' && pay) {
      await orders.recordPaymentFailure(pay);
      await finishWebhook(id, 'PROCESSED');
    } else if (b.event === 'refund.processed' && ref) {
      const done = await refunds.markProcessed({ gatewayRefundId: ref.id, refundId: ref.notes && ref.notes.figlo_refund_id, source: 'webhook' });
      await finishWebhook(id, done ? 'PROCESSED' : 'IGNORED');
    } else if (b.event === 'refund.failed' && ref) {
      await refunds.failRefund({ gatewayRefundId: ref.id, refundId: ref.notes && ref.notes.figlo_refund_id, error: 'Razorpay reported refund failure' });
      await finishWebhook(id, 'PROCESSED');
    } else {
      await finishWebhook(id, 'IGNORED');
    }
  } catch (err) {
    await finishWebhook(id, 'FAILED', err.message);
    throw err; // 500 → Razorpay retries; our duplicate check lets the retry through because status is FAILED
  }
  return { ok: true };
});

r.post('/api/hooks/logistics', { webhook: true }, async ctx => {
  const ok = sr.verifyWebhook(ctx.req.headers['x-api-key']);
  const b = ctx.body || {};
  const eventId = `${V.str(b.awb, 40)}|${V.str(b.current_status, 60)}|${V.str(b.current_timestamp, 40)}`;
  const id = await logWebhook('SHIPROCKET', eventId, V.str(b.current_status, 60), ok, ok ? b : { note: 'token failed', ip: ctx.ip });
  if (!ok) fail(401, 'Bad token');
  if (!id) return { ok: true, duplicate: true };
  try {
    const res = await shipping.handleShiprocketWebhook(b);
    await finishWebhook(id, res.status === 'UNKNOWN_AWB' || res.status === 'NO_AWB' ? 'IGNORED' : 'PROCESSED', res.status);
  } catch (err) {
    await finishWebhook(id, 'FAILED', err.message);
    captureException(err, { source: 'shiprocket-webhook' });
  }
  return { ok: true }; // Shiprocket expects 200 always
});

r.get('/api/hooks/whatsapp', { webhook: true }, ctx => {
  const q = ctx.query;
  if (q.get('hub.mode') === 'subscribe' && config.whatsapp.verifyToken && q.get('hub.verify_token') === config.whatsapp.verifyToken) return ctx.text(q.get('hub.challenge') || '');
  fail(403, 'Verification failed');
});
r.post('/api/hooks/whatsapp', { webhook: true }, async ctx => {
  const ok = whatsapp.verifySignature(ctx.raw, ctx.req.headers['x-hub-signature-256']);
  if (!ok) { await logWebhook('WHATSAPP', 'bad:' + Date.now() + Math.random(), 'unverified', false, { ip: ctx.ip }); fail(401, 'Bad signature'); }
  for (const entry of ctx.body.entry || []) for (const ch of entry.changes || []) {
    for (const st of (ch.value && ch.value.statuses) || []) await notifyS.applyWhatsAppStatus(st).catch(err => log.warn('wa_status_failed', { err: err.message }));
    if (ch.value && ch.value.messages && ch.value.messages.length) log.info('whatsapp_inbound', { count: ch.value.messages.length }); // replies go to the WhatsApp Business inbox
  }
  return { ok: true };
});

// ───────────── admin / ops / brand portal ─────────────
r.get('/api/admin/me', ctx => { const u = needStaff(ctx); return { user: auth.publicUser(u), shippingMode: config.has.shiprocket ? 'SHIPROCKET' : 'MANUAL' }; });
r.get('/api/admin/dashboard', ctx => admin.dashboard(needStaff(ctx)));
r.get('/api/admin/orders', ctx => admin.listOrders(needStaff(ctx), ctx.query));
r.get('/api/admin/orders.csv', async ctx => ctx.csv(await admin.exportOrdersCsv(needStaff(ctx, OPS), ctx.query), 'figlo-orders.csv'));
r.get('/api/admin/orders/:ref', ctx => admin.orderAdmin(needStaff(ctx), ctx.params.ref));
r.get('/api/admin/orders/:ref/invoice', async ctx => { needStaff(ctx, OPS); return ctx.html(await views.invoiceHtml(null, ctx.params.ref, true)); });
async function staffOrder(ctx, roles = STAFF) {
  const u = needStaff(ctx, roles);
  const view = await admin.orderAdmin(u, ctx.params.ref); // also enforces brand scoping
  return { u, o: view.order };
}
const brandFor = (u, b) => (u.role === 'BRAND_PARTNER' ? u.brand_id : V.int(b, 1, 1e6) || fail(400, 'Choose a brand'));
r.post('/api/admin/orders/:ref/ship', async ctx => { const { u, o } = await staffOrder(ctx); return shipping.requestShipment(o.id, brandFor(u, ctx.body.brandId), u.id); });
r.post('/api/admin/orders/:ref/manual-shipment', async ctx => {
  const { u, o } = await staffOrder(ctx);
  return shipping.manualShipment({ orderId: o.id, brandId: brandFor(u, ctx.body.brandId), courier: ctx.body.courier, awb: ctx.body.awb, trackingUrl: ctx.body.trackingUrl, actor: u.id });
});
r.post('/api/admin/shipments/:id/status', async ctx => {
  const u = needStaff(ctx);
  const s = await db.one('SELECT * FROM shipments WHERE id=$1', [V.uuid(ctx.params.id)]);
  if (!s) fail(404, 'Shipment not found');
  if (u.role === 'BRAND_PARTNER' && s.brand_id !== u.brand_id) fail(403, 'Not your shipment');
  if (s.provider === 'SHIPROCKET' && u.role !== 'ADMIN') fail(409, 'Shiprocket parcels update automatically. Ask an admin to override.');
  return shipping.setShipmentStatus({ shipmentId: s.id, status: V.str(ctx.body.status, 30), note: ctx.body.note, actor: u.id });
});
r.post('/api/admin/orders/:ref/cancel', async ctx => { const { u, o } = await staffOrder(ctx, OPS); return orders.cancelOrder({ orderId: o.id, reason: V.str(ctx.body.reason, 200) || 'Cancelled by FIGLO', actor: u.id, byCustomer: false }); });
r.post('/api/admin/orders/:ref/note', async ctx => {
  const { u, o } = await staffOrder(ctx);
  const note = V.str(ctx.body.note, 500); if (!note) fail(400, 'Note is empty');
  await db.q(`INSERT INTO order_events (order_id, kind, note, actor, public) VALUES ($1,'NOTE',$2,$3,FALSE)`, [o.id, note, u.name || u.id]);
  return { ok: true };
});
r.post('/api/admin/orders/:ref/refund', async ctx => {
  const { u, o } = await staffOrder(ctx, ADMIN);
  const amount = Math.round(+ctx.body.amount * 100);
  if (!(amount > 0)) fail(400, 'Enter an amount');
  const reason = V.str(ctx.body.reason, 200); if (!reason) fail(400, 'Give a reason (goodwill, damaged item…)');
  const ref = await tx(async t => refunds.createRefund(t, { order: await t.one('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [o.id]), amountPaise: amount, reason, by: u.id }));
  if (!ref) fail(409, 'Nothing left to refund on this order');
  return ref;
});
r.post('/api/admin/orders/:ref/resend', async ctx => {
  const { o } = await staffOrder(ctx, OPS);
  const ev = V.str(ctx.body.event, 40);
  if (!notifyS.SUBJECT[ev]) fail(400, 'Unknown message type');
  return { queued: await tx(async t => notifyS.notify(t, ev, await t.one('SELECT * FROM orders WHERE id=$1', [o.id]), ctx.body.extra || {}, { dedupRef: 'manual:' + Date.now() })) };
});

r.get('/api/admin/returns', ctx => admin.returnsList(needStaff(ctx), ctx.query));
async function staffReturn(ctx, roles = OPS) {
  const u = needStaff(ctx, roles);
  const ret = await db.one('SELECT * FROM returns WHERE id=$1 OR number=$2', [V.uuid(ctx.params.id), ctx.params.id]);
  if (!ret) fail(404, 'Return not found');
  return { u, ret };
}
r.post('/api/admin/returns/:id/decide', async ctx => { const { u, ret } = await staffReturn(ctx); return returns.decide(ret.id, { approve: !!ctx.body.approve, note: ctx.body.note, actor: u.id }); });
r.post('/api/admin/returns/:id/received', async ctx => { const { u, ret } = await staffReturn(ctx); return returns.markReceived(ret.id, u.id); });
r.post('/api/admin/returns/:id/picked-up', async ctx => { const { u, ret } = await staffReturn(ctx); return tx(t => returns.setReturnStatus(t, ret.id, 'PICKED_UP', { actor: u.id })); });
r.post('/api/admin/returns/:id/qc', async ctx => { const { u, ret } = await staffReturn(ctx); return returns.qc(ret.id, { pass: !!ctx.body.pass, restock: ctx.body.restock !== false, note: ctx.body.note, actor: u.id }); });

r.get('/api/admin/inventory', ctx => admin.inventory(needStaff(ctx), ctx.query));
r.post('/api/admin/inventory/:variantId', ctx => admin.adjustStock(needStaff(ctx), +ctx.params.variantId, ctx.body));
r.get('/api/admin/inventory/:variantId/movements', ctx => admin.movements(needStaff(ctx), +ctx.params.variantId));
r.get('/api/admin/products', ctx => admin.products(needStaff(ctx)));
r.post('/api/admin/products', ctx => admin.createProduct(needStaff(ctx), ctx.body));
r.post('/api/admin/products/:id', ctx => admin.updateProduct(needStaff(ctx), +ctx.params.id, ctx.body));
r.get('/api/admin/coupons', ctx => { needStaff(ctx, OPS); return admin.coupons(); });
r.post('/api/admin/coupons', ctx => admin.saveCoupon(needStaff(ctx, ADMIN), ctx.body));
r.get('/api/admin/notifications', ctx => { needStaff(ctx, OPS); return admin.notifications(ctx.query); });
r.post('/api/admin/notifications/:id/replay', ctx => { needStaff(ctx, OPS); return admin.replayNotification(V.uuid(ctx.params.id) || fail(400, 'Bad id')); });
r.get('/api/admin/jobs', ctx => { needStaff(ctx, OPS); return admin.jobs(ctx.query); });
r.post('/api/admin/jobs/:id/replay', ctx => { needStaff(ctx, OPS); return admin.replayJob(ctx.params.id); });
r.get('/api/admin/webhooks', ctx => { needStaff(ctx, OPS); return admin.webhooks(ctx.query); });
r.get('/api/admin/audit', ctx => { needStaff(ctx, ADMIN); return admin.auditLog(ctx.query); });
r.get('/api/admin/users', ctx => { needStaff(ctx, ADMIN); return admin.users(ctx.query); });
r.post('/api/admin/users/:id', ctx => admin.setUser(needStaff(ctx, ADMIN), V.uuid(ctx.params.id) || fail(400, 'Bad id'), ctx.body));
r.get('/api/admin/brands', ctx => { needStaff(ctx); return admin.brands(); });
r.post('/api/admin/brands', ctx => { needStaff(ctx, ADMIN); return admin.saveBrand(ctx.body); });
r.post('/api/admin/tasks/:name/run', async ctx => {
  needStaff(ctx, ADMIN);
  const t = watchdog.TASKS.find(x => x.name === ctx.params.name) || fail(404, 'Unknown task');
  await watchdog.runTask(t);
  return watchdog.lastRun[t.name];
});
r.get('/api/admin/tickets', ctx => { needStaff(ctx, OPS); return tickets.list(ctx.query); });
r.post('/api/admin/tickets/:id', ctx => tickets.update(needStaff(ctx, OPS), ctx.params.id, ctx.body));
r.get('/api/admin/health', ctx => { needStaff(ctx, OPS); return { api: apiHealth(), tasks: watchdog.lastRun, warnings: config.warnings }; });

module.exports = r;
