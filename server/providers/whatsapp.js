// WhatsApp Business Platform — Meta Cloud API (direct). Business-initiated messages must use approved templates.
'use strict';
const config = require('../config');
const log = require('../lib/log');
const { NonRetryable } = require('../lib/queue');
const { hmacHex, safeEqual } = require('../lib/http');

// Error codes that will never succeed on retry (bad template/params, invalid or blocked recipient, auth/permission problems).
const PERMANENT = new Set([100, 131008, 131009, 131021, 131026, 131030, 131045, 131047, 131051, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 133010, 190, 10, 200]);

async function sendTemplate({ to, template, params = [], buttonParam = null, lang }) {
  const { token, phoneNumberId, version, base } = config.whatsapp;
  if (!token || !phoneNumberId) {
    log.info('whatsapp_logged_not_sent', { to, template, params });
    return { provider: 'LOG', id: null, skipped: true };
  }
  const components = [];
  if (params.length) components.push({ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p).slice(0, 1000) })) });
  if (buttonParam !== null) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(buttonParam) }] });
  let r;
  try {
    r = await fetch(`${base}/${version}/${phoneNumberId}/messages`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: to.replace(/^\+/, ''), type: 'template',
        template: { name: template, language: { code: lang || config.whatsapp.lang }, components } }),
    });
  } catch (err) {
    throw new Error('WhatsApp API unreachable: ' + err.message);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = j.error && j.error.code;
    const msg = `WhatsApp ${code || r.status}: ${(j.error && (j.error.error_data && j.error.error_data.details || j.error.message)) || 'error'}`;
    if (PERMANENT.has(code) || (r.status >= 400 && r.status < 500 && r.status !== 429 && !code)) throw new NonRetryable(msg);
    throw new Error(msg);
  }
  const id = j.messages && j.messages[0] && j.messages[0].id;
  if (!id) throw new Error('WhatsApp response had no message id');
  return { provider: 'META', id };
}

const verifySignature = (raw, header) => !!config.whatsapp.appSecret && safeEqual('sha256=' + hmacHex(raw, config.whatsapp.appSecret), header);

module.exports = { sendTemplate, verifySignature };
