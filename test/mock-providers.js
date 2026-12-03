// Local stand-in for Razorpay, Resend, WhatsApp Cloud API, Shiprocket and Google certs — used only by the test suite.
'use strict';
const http = require('http');
const crypto = require('crypto');

function startMock(port, { googleJwk } = {}) {
  const st = { orders: {}, payments: {}, refunds: {}, refundKeys: {}, calls: [], emails: [], whatsapp: [], sr: { n: 1000 }, fail: {} };
  const rid = p => p + '_' + crypto.randomBytes(7).toString('hex');
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const u = new URL(req.url, 'http://x'), p = u.pathname;
      st.calls.push({ method: req.method, path: p, body, headers: req.headers });
      const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const failing = Object.keys(st.fail).find(k => p.includes(k) && st.fail[k] > 0);
      if (failing) { st.fail[failing]--; return send(503, { error: { description: 'mock outage' }, message: 'mock outage' }); }
      let m;
      // ---- test controls ----
      if (p === '/__pay') { // customer pays a Razorpay order
        const o = st.orders[body.order_id];
        const pay = { id: rid('pay'), entity: 'payment', order_id: body.order_id, amount: body.amount ?? o.amount, currency: 'INR', status: body.status || 'captured', method: 'upi', error_code: body.status === 'failed' ? 'BAD_REQUEST_ERROR' : null, error_description: body.status === 'failed' ? 'Payment declined by bank' : null };
        st.payments[pay.id] = pay;
        return send(200, pay);
      }
      if (p === '/__state') return send(200, { emails: st.emails, whatsapp: st.whatsapp, refunds: st.refunds, calls: st.calls.length });
      if (p === '/__fail') { st.fail[body.path] = body.times; return send(200, { ok: true }); }
      // ---- Razorpay ----
      if (p === '/v1/orders' && req.method === 'POST') { const o = { id: rid('order'), entity: 'order', amount: body.amount, currency: 'INR', receipt: body.receipt, notes: body.notes, status: 'created' }; st.orders[o.id] = o; return send(200, o); }
      if ((m = p.match(/^\/v1\/orders\/([^/]+)\/payments$/))) return send(200, { entity: 'collection', items: Object.values(st.payments).filter(x => x.order_id === m[1]) });
      if ((m = p.match(/^\/v1\/payments\/([^/]+)$/))) return st.payments[m[1]] ? send(200, st.payments[m[1]]) : send(404, { error: { description: 'not found' } });
      if ((m = p.match(/^\/v1\/payments\/([^/]+)\/capture$/))) { const x = st.payments[m[1]]; x.status = 'captured'; return send(200, x); }
      if ((m = p.match(/^\/v1\/payments\/([^/]+)\/refund$/))) {
        const key = req.headers['x-refund-idempotency'];
        if (key && st.refundKeys[key]) return send(200, st.refunds[st.refundKeys[key]]);
        const r = { id: rid('rfnd'), entity: 'refund', payment_id: m[1], amount: body.amount, status: 'processed', notes: body.notes };
        st.refunds[r.id] = r; if (key) st.refundKeys[key] = r.id;
        return send(200, r);
      }
      // ---- Resend ----
      if (p === '/emails') { const id = rid('email'); st.emails.push({ id, ...body, idem: req.headers['idempotency-key'] }); return send(200, { id }); }
      // ---- WhatsApp Cloud API ----
      if ((m = p.match(/^\/v\d+\.\d+\/[^/]+\/messages$/))) {
        if (body.to === '919999999999') return send(400, { error: { code: 131026, message: 'Message undeliverable' } });
        const id = 'wamid.' + crypto.randomBytes(8).toString('hex'); st.whatsapp.push({ id, ...body }); return send(200, { messages: [{ id }] });
      }
      // ---- Shiprocket ----
      if (p === '/v1/external/auth/login') return send(200, { token: 'sr-token' });
      if (p === '/v1/external/orders/create/adhoc' || p === '/v1/external/orders/create/return') { st.sr.n++; return send(200, { order_id: st.sr.n, shipment_id: st.sr.n + 50000, status: 'NEW' }); }
      if (p === '/v1/external/courier/assign/awb') return send(200, { awb_assign_status: 1, response: { data: { awb_code: 'AWB' + body.shipment_id, courier_name: 'Delhivery Surface' } } });
      if (p === '/v1/external/courier/generate/pickup') return send(200, { pickup_status: 1 });
      if (p === '/v1/external/courier/generate/label') return send(200, { label_created: 1, label_url: 'https://example.com/label.pdf' });
      if (p === '/v1/external/orders/cancel') return send(200, { message: 'cancelled' });
      if ((m = p.match(/^\/v1\/external\/courier\/track\/awb\/(.+)$/))) return send(200, { tracking_data: { shipment_track: [{ current_status: 'IN TRANSIT' }], shipment_track_activities: [{ date: '2026-12-01 10:00:00', 'sr-status-label': 'IN TRANSIT', activity: 'Bag received', location: 'Bhiwandi' }] } });
      // ---- Google certs ----
      if (p === '/certs') return send(200, { keys: googleJwk ? [googleJwk] : [] });
      send(404, { error: 'mock: no route ' + p });
    });
  });
  return new Promise(ok => server.listen(port, () => ok({ server, st })));
}

module.exports = { startMock };
