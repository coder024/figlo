// Razorpay REST client: orders, payments, capture, idempotent refunds, signature checks.
'use strict';
const config = require('../config');
const { hmacHex, safeEqual } = require('../lib/http');

class GatewayError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; this.nonRetryable = status >= 400 && status < 500 && status !== 429 && status !== 409; }
}

async function call(method, pathname, body, extraHeaders = {}) {
  const { keyId, keySecret, base } = config.razorpay;
  if (!keyId || !keySecret) throw new GatewayError('Razorpay is not configured', 503);
  let r;
  try {
    r = await fetch(base + pathname, {
      method, signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(keyId + ':' + keySecret).toString('base64'), ...extraHeaders },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new GatewayError('Razorpay unreachable: ' + err.message, 0);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new GatewayError((j.error && j.error.description) || `Razorpay HTTP ${r.status}`, r.status, j);
  return j;
}

module.exports = {
  GatewayError,
  createOrder: ({ amountPaise, receipt, notes }) => call('POST', '/v1/orders', { amount: amountPaise, currency: 'INR', receipt, notes, payment_capture: 1 }),
  fetchPayment: id => call('GET', `/v1/payments/${encodeURIComponent(id)}`),
  fetchOrderPayments: orderId => call('GET', `/v1/orders/${encodeURIComponent(orderId)}/payments`),
  capture: (paymentId, amountPaise) => call('POST', `/v1/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountPaise, currency: 'INR' }),
  // X-Refund-Idempotency makes retries safe: same key → same refund, never a second one.
  refund: (paymentId, amountPaise, { idempotencyKey, notes, receipt }) =>
    call('POST', `/v1/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise, speed: 'normal', notes, receipt }, { 'X-Refund-Idempotency': idempotencyKey }),
  fetchRefund: id => call('GET', `/v1/refunds/${encodeURIComponent(id)}`),
  verifyCheckout: (orderId, paymentId, signature) => safeEqual(hmacHex(`${orderId}|${paymentId}`, config.razorpay.keySecret), signature),
  verifyWebhook: (raw, signature) => !!config.razorpay.webhookSecret && safeEqual(hmacHex(raw, config.razorpay.webhookSecret), signature),
};
