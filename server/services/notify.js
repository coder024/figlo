// Customer notifications (WhatsApp + email). Rows are written in the caller's transaction (outbox) and sent by the queue worker.
'use strict';
const config = require('../config');
const { db } = require('../db');
const queue = require('../lib/queue');
const log = require('../lib/log');
const whatsapp = require('../providers/whatsapp');
const { sendEmail } = require('../providers/email');

const inr = paise => '₹' + (Math.round(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const first = name => String(name || '').trim().split(/\s+/)[0] || 'there';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const orderUrl = n => `${config.appUrl}/o/${encodeURIComponent(n)}`;
const trackUrl = awb => `${config.appUrl}/track/${encodeURIComponent(awb)}`;
const istTime = d => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' });

// WhatsApp template names + parameter order. Create these exact templates in WhatsApp Manager (see docs/WHATSAPP_TEMPLATES.md).
const WA = {
  ORDER_CONFIRMED:    { t: 'figlo_order_confirmed',   p: x => [x.name, x.number, x.amount], button: x => x.number },
  PAYMENT_FAILED:     { t: 'figlo_payment_failed',    p: x => [x.name, x.number, x.holdUntil], button: x => x.number },
  ORDER_SHIPPED:      { t: 'figlo_order_shipped',     p: x => [x.name, x.number, x.courier || 'our courier partner', x.awb], button: x => x.awb },
  OUT_FOR_DELIVERY:   { t: 'figlo_out_for_delivery',  p: x => [x.name, x.number], button: x => x.awb },
  ORDER_DELIVERED:    { t: 'figlo_order_delivered',   p: x => [x.name, x.number], button: x => x.number },
  DELIVERY_DELAYED:   { t: 'figlo_delivery_delayed',  p: x => [x.name, x.number], button: x => x.number },
  ORDER_CANCELLED:    { t: 'figlo_order_cancelled',   p: x => [x.name, x.number, x.refundNote || 'No payment was taken.'], button: x => x.number },
  REFUND_INITIATED:   { t: 'figlo_refund_update',     p: x => [x.name, x.amount, x.number, 'initiated'], button: x => x.number },
  REFUND_PROCESSED:   { t: 'figlo_refund_update',     p: x => [x.name, x.amount, x.number, 'processed'], button: x => x.number },
  RETURN_UPDATE:      { t: 'figlo_return_update',     p: x => [x.name, x.returnNumber, x.number, x.returnStatus], button: x => x.number },
  LOGIN_OTP:          { t: 'figlo_login_otp',         p: x => [x.code], button: x => x.code },
};

const SUBJECT = {
  ORDER_CONFIRMED: x => `Order confirmed · ${x.number}`,
  PAYMENT_FAILED: x => `Payment didn't go through · ${x.number}`,
  ORDER_SHIPPED: x => `Your FIGLO order has shipped · ${x.number}`,
  OUT_FOR_DELIVERY: x => `Out for delivery today · ${x.number}`,
  ORDER_DELIVERED: x => `Delivered · ${x.number}`,
  DELIVERY_DELAYED: x => `A quick update on ${x.number}`,
  ORDER_CANCELLED: x => `Order cancelled · ${x.number}`,
  REFUND_INITIATED: x => `Refund of ${x.amount} initiated · ${x.number}`,
  REFUND_PROCESSED: x => `Refund of ${x.amount} processed · ${x.number}`,
  RETURN_UPDATE: x => `Return ${x.returnNumber}: ${x.returnStatus}`,
};

const LEAD = {
  ORDER_CONFIRMED: x => `Thank you, ${esc(x.name)}. Your order <b>${esc(x.number)}</b> is confirmed and our partners are getting it ready.`,
  PAYMENT_FAILED: x => `Your payment for order <b>${esc(x.number)}</b> didn't go through, so nothing was charged. We're holding your items until <b>${esc(x.holdUntil)}</b>. Complete your payment to keep them.`,
  ORDER_SHIPPED: x => `Good news, ${esc(x.name)}: order <b>${esc(x.number)}</b> has shipped with ${esc(x.courier || 'our courier partner')}. Tracking number <b>${esc(x.awb)}</b>.`,
  OUT_FOR_DELIVERY: x => `Order <b>${esc(x.number)}</b> is out for delivery today. Please keep your phone handy for the delivery partner.`,
  ORDER_DELIVERED: x => `Order <b>${esc(x.number)}</b> has been delivered. We hope you love it. If anything isn't right, you can request a return from your order page within ${config.commerce.returnWindowDays} days.`,
  DELIVERY_DELAYED: x => `Order <b>${esc(x.number)}</b> is taking a little longer than we promised. We're on it with the courier and will update you as soon as it moves.`,
  ORDER_CANCELLED: x => `Order <b>${esc(x.number)}</b> has been cancelled. ${esc(x.refundNote || '')}`,
  REFUND_INITIATED: x => `We've initiated a refund of <b>${esc(x.amount)}</b> for order <b>${esc(x.number)}</b>. Banks usually take 5–7 working days to credit it.`,
  REFUND_PROCESSED: x => `Your refund of <b>${esc(x.amount)}</b> for order <b>${esc(x.number)}</b> has been processed by our payment partner.`,
  RETURN_UPDATE: x => `Your return <b>${esc(x.returnNumber)}</b> for order <b>${esc(x.number)}</b> is now: <b>${esc(x.returnStatus)}</b>.${x.returnNote ? ' ' + esc(x.returnNote) : ''}`,
};

function emailHtml(event, x, order, items) {
  const cta = ['ORDER_SHIPPED', 'OUT_FOR_DELIVERY'].includes(event) && x.awb ? ['Track your parcel', trackUrl(x.awb)] : event === 'PAYMENT_FAILED' ? ['Complete payment', orderUrl(x.number)] : ['View your order', orderUrl(x.number)];
  const table = event === 'ORDER_CONFIRMED' && items && items.length ? `
    <table width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0;border-top:1px solid #e9e4de">${items.map(i => `
      <tr><td style="padding:12px 0;border-bottom:1px solid #e9e4de;font-size:14px">${esc(i.name)}${i.size ? ` · ${esc(i.size)}` : ''}<br><span style="color:#8a8178">Qty ${i.qty}</span></td>
      <td align="right" style="padding:12px 0;border-bottom:1px solid #e9e4de;font-size:14px">${inr(i.line_paise)}</td></tr>`).join('')}
      <tr><td style="padding:8px 0;font-size:13px;color:#8a8178">Subtotal</td><td align="right" style="font-size:13px">${inr(order.subtotal_paise)}</td></tr>
      ${order.discount_paise ? `<tr><td style="padding:4px 0;font-size:13px;color:#8a8178">Discount${order.coupon ? ' (' + esc(order.coupon) + ')' : ''}</td><td align="right" style="font-size:13px">−${inr(order.discount_paise)}</td></tr>` : ''}
      <tr><td style="padding:4px 0;font-size:13px;color:#8a8178">Shipping</td><td align="right" style="font-size:13px">${order.shipping_paise ? inr(order.shipping_paise) : 'Free'}</td></tr>
      <tr><td style="padding:10px 0;font-size:15px;font-weight:700">Total paid</td><td align="right" style="font-size:15px;font-weight:700">${inr(order.total_paise)}</td></tr>
    </table>
    ${order.address && order.address.line1 ? `<p style="font-size:13px;color:#5f5750;line-height:1.6"><b>Delivering to</b><br>${esc(order.address.name)}<br>${esc(order.address.line1)}${order.address.line2 ? ', ' + esc(order.address.line2) : ''}<br>${esc(order.address.city)}, ${esc(order.address.state)} ${esc(order.address.pin)}</p>` : ''}` : '';
  return `<!doctype html><html><body style="margin:0;background:#f6f3ef;font-family:Inter,Helvetica,Arial,sans-serif;color:#111010">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 14px">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:18px;overflow:hidden">
    <tr><td style="background:#111010;padding:22px 30px;color:#fff;font-size:22px;font-weight:800;letter-spacing:-.04em">FIGLO<span style="color:#e8b4c4">✦</span><span style="float:right;font-size:11px;font-weight:500;letter-spacing:.2em;color:#b8b2ab;padding-top:8px">TRAIN. THEN GLOW.</span></td></tr>
    <tr><td style="padding:30px">
      <p style="font-size:16px;line-height:1.6;margin:0">${LEAD[event](x)}</p>
      ${table}
      <p style="margin:26px 0 6px"><a href="${cta[1]}" style="display:inline-block;background:#111010;color:#fff;text-decoration:none;padding:13px 24px;border-radius:999px;font-weight:600;font-size:14px">${cta[0]} →</a></p>
    </td></tr>
    <tr><td style="padding:20px 30px;background:#faf8f5;font-size:12px;color:#8a8178;line-height:1.6">Questions? Reply to this email or write to ${esc(config.business.supportEmail)}${config.business.supportPhone ? ' · ' + esc(config.business.supportPhone) : ''}. Complaints: ${esc(config.business.grievanceEmail)}.<br>FIGLO is owned and operated by ${esc(config.business.legalName)}${config.business.cin ? ' · CIN ' + esc(config.business.cin) : ''}${config.business.gstin ? ' · GSTIN ' + esc(config.business.gstin) : ''}${config.business.address ? '<br>' + esc(config.business.address) : ''}<br><a href="${config.appUrl}/privacy-policy" style="color:#8a8178">Privacy</a> · <a href="${config.appUrl}/return-refund-policy" style="color:#8a8178">Returns & refunds</a> · <a href="${config.appUrl}" style="color:#8a8178">figlo.in</a></td></tr>
  </table></td></tr></table></body></html>`;
}

// Build common params for an order event.
function orderParams(order, extra = {}) {
  return { name: first(order.address && order.address.name || order.customer_name), number: order.number, amount: inr(order.total_paise), ...extra };
}

/**
 * Queue an event's notifications inside the caller's transaction.
 * dedupRef distinguishes repeated events of the same type for one order (e.g. a refund id or shipment id).
 */
async function notify(h, event, order, extra = {}, { dedupRef = '', channels = ['WHATSAPP', 'EMAIL'] } = {}) {
  const params = orderParams(order, extra);
  const queued = [];
  for (const channel of channels) {
    const recipient = channel === 'WHATSAPP' ? (order.whatsapp_opt_in !== false && order.phone) : order.email;
    if (!recipient || (channel === 'WHATSAPP' && !WA[event]) || (channel === 'EMAIL' && !SUBJECT[event])) continue;
    const dedupKey = `${event}:${channel}:${order.id}${dedupRef ? ':' + dedupRef : ''}`;
    const row = await h.one(
      `INSERT INTO notifications (dedup_key, event, channel, recipient, user_id, order_id, template, params)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (dedup_key) DO NOTHING RETURNING id`,
      [dedupKey, event, channel, recipient, order.user_id || null, order.id, channel === 'WHATSAPP' ? WA[event].t : 'email:' + event, JSON.stringify(params)]);
    if (row) { await queue.enqueue(h, 'notify.send', { id: row.id }, { dedupKey: 'notify:' + row.id }); queued.push(row.id); }
  }
  return queued;
}

// OTP goes to a phone, not an order.
async function notifyOtp(h, phone, code, ref) {
  const row = await h.one(
    `INSERT INTO notifications (dedup_key, event, channel, recipient, template, params) VALUES ($1,'LOGIN_OTP','WHATSAPP',$2,$3,$4) RETURNING id`,
    [`LOGIN_OTP:${phone}:${ref}`, phone, WA.LOGIN_OTP.t, JSON.stringify({ code })]);
  await queue.enqueue(h, 'notify.send', { id: row.id }, { dedupKey: 'notify:' + row.id, maxAttempts: 3 });
  return row.id;
}

queue.register('notify.send', async ({ id }) => {
  const n = await db.one('SELECT * FROM notifications WHERE id=$1', [id]);
  if (!n || ['SENT', 'DELIVERED', 'READ', 'SKIPPED'].includes(n.status)) return;
  if (n.event === 'LOGIN_OTP' && Date.now() - new Date(n.created_at).getTime() > 5 * 60e3) {
    await db.q(`UPDATE notifications SET status='SKIPPED', last_error='OTP expired before it could be sent', updated_at=now() WHERE id=$1`, [id]);
    return;
  }
  await db.q('UPDATE notifications SET attempts=attempts+1, updated_at=now() WHERE id=$1', [id]);
  const x = n.params;
  let result;
  try {
    if (n.channel === 'WHATSAPP') {
      const spec = WA[n.event];
      result = await whatsapp.sendTemplate({ to: n.recipient, template: spec.t, params: spec.p(x), buttonParam: spec.button ? spec.button(x) : null });
    } else {
      const order = n.order_id ? await db.one('SELECT * FROM orders WHERE id=$1', [n.order_id]) : null;
      const items = n.event === 'ORDER_CONFIRMED' && order ? await db.all('SELECT * FROM order_items WHERE order_id=$1 ORDER BY id', [order.id]) : [];
      result = await sendEmail({ to: n.recipient, subject: SUBJECT[n.event](x), html: emailHtml(n.event, x, order || {}, items), idempotencyKey: 'figlo-' + n.id, tags: [{ name: 'event', value: n.event }] });
    }
  } catch (err) {
    await db.q(`UPDATE notifications SET status='FAILED', last_error=$2, updated_at=now() WHERE id=$1`, [id, String(err.message).slice(0, 500)]);
    throw err;
  }
  await db.q(`UPDATE notifications SET status=$2, provider=$3, provider_message_id=$4, sent_at=now(), last_error=NULL, updated_at=now() WHERE id=$1`,
    [id, result.skipped ? 'SKIPPED' : 'SENT', result.provider, result.id]);
});

// When the queue gives up, the notification is marked DEAD (the queue already alerted ops).
queue.onDead(async (job, error) => {
  if (job.type === 'notify.send') await db.q(`UPDATE notifications SET status='DEAD', last_error=$2, updated_at=now() WHERE id=$1`, [job.payload.id, error]);
});

// Delivery receipts from the WhatsApp webhook.
async function applyWhatsAppStatus(st) {
  const map = { sent: 'SENT', delivered: 'DELIVERED', read: 'READ', failed: 'FAILED' };
  const status = map[st.status];
  if (!status) return false;
  const rank = { SENT: 1, DELIVERED: 2, READ: 3, FAILED: 9 };
  const n = await db.one('SELECT id, status FROM notifications WHERE provider_message_id=$1', [st.id]);
  if (!n) return false;
  if (status !== 'FAILED' && (rank[n.status] || 0) >= rank[status]) return true;
  const err = st.errors && st.errors[0] ? `${st.errors[0].code}: ${st.errors[0].title || st.errors[0].message}` : null;
  await db.q(`UPDATE notifications SET status=$2, delivered_at=CASE WHEN $2 IN ('DELIVERED','READ') THEN COALESCE(delivered_at, now()) ELSE delivered_at END, last_error=COALESCE($3,last_error), updated_at=now() WHERE id=$1`, [n.id, status, err]);
  if (status === 'FAILED') log.warn('whatsapp_delivery_failed', { id: n.id, err });
  return true;
}

module.exports = { notify, notifyOtp, applyWhatsAppStatus, inr, first, istTime, WA, SUBJECT, emailHtml };
