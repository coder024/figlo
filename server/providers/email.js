// Transactional email via Resend (https://resend.com). Without RESEND_API_KEY, emails are logged instead of sent.
'use strict';
const config = require('../config');
const log = require('../lib/log');
const { NonRetryable } = require('../lib/queue');

async function sendEmail({ to, subject, html, text, idempotencyKey, tags }) {
  if (!config.email.resendKey) {
    log.info('email_logged_not_sent', { to, subject });
    return { provider: 'LOG', id: null, skipped: true };
  }
  let r;
  try {
    r = await fetch(config.email.base + '/emails', {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${config.email.resendKey}`, 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey.slice(0, 256) } : {}) },
      body: JSON.stringify({ from: config.email.from, to: [to], reply_to: config.email.replyTo, subject, html, text, tags }),
    });
  } catch (err) {
    throw new Error('Email provider unreachable: ' + err.message);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j.message || `Resend HTTP ${r.status}`;
    if ([400, 401, 403, 422].includes(r.status)) throw new NonRetryable(msg);
    throw new Error(msg);
  }
  return { provider: 'RESEND', id: j.id };
}

module.exports = { sendEmail };
