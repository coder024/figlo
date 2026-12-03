// Central configuration. Reads process env (and ./.env locally), validates it, and refuses to boot unsafe production configs.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const E = { ...process.env };
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*([^#\r\n]*?)\s*(#.*)?$/);
    if (m && E[m[1]] === undefined) E[m[1]] = m[2];
  }
} catch { /* no .env file — fine on hosts */ }

const list = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v, d) => (v === undefined || v === '' || Number.isNaN(+v) ? d : +v);

const env = E.NODE_ENV || 'development';
const prod = env === 'production';
const port = int(E.PORT, 3000);

const config = {
  root: ROOT,
  env,
  prod,
  test: env === 'test',
  port,
  appUrl: (E.APP_URL || (prod ? 'https://figlo.in' : `http://localhost:${port}`)).replace(/\/$/, ''),
  release: E.RENDER_GIT_COMMIT || E.RELEASE || 'dev',
  trustProxy: bool(E.TRUST_PROXY, prod),
  runWorker: bool(E.RUN_WORKER, true),            // run queue worker + schedulers inside the web process
  secret: E.APP_SECRET || E.SESSION_SECRET || '',

  db: {
    url: E.DATABASE_URL || '',
    ssl: E.DATABASE_SSL ? bool(E.DATABASE_SSL) : /render\.com|amazonaws|supabase|neon\.tech/.test(E.DATABASE_URL || ''),
    poolMax: int(E.PG_POOL_MAX, 10),
  },

  business: {
    name: 'FIGLO',
    legalName: E.BUSINESS_LEGAL_NAME || 'Kapexis Technologies Private Limited',
    cin: E.BUSINESS_CIN || '',
    gstin: E.BUSINESS_GSTIN || '',
    address: E.BUSINESS_ADDRESS || '',                 // full registered office address, Hyderabad
    state: E.BUSINESS_STATE || 'Telangana',
    supportEmail: E.SUPPORT_EMAIL || 'support@figlo.in',
    helloEmail: E.HELLO_EMAIL || 'hello@figlo.in',
    partnershipsEmail: E.PARTNERSHIPS_EMAIL || 'partnerships@figlo.in',
    grievanceEmail: E.GRIEVANCE_EMAIL || 'grievance@figlo.in',
    founderEmail: E.FOUNDER_EMAIL || 'khushboo@figlo.in',
    supportPhone: E.SUPPORT_PHONE || '',
    supportHours: E.SUPPORT_HOURS || 'Monday to Saturday, 10:00 AM – 6:00 PM IST',
    grievanceOfficer: E.GRIEVANCE_OFFICER || 'Khushboo Kumari',
    grievanceDesignation: E.GRIEVANCE_DESIGNATION || 'Founder, CEO & Grievance Officer',
    policyDate: E.POLICY_EFFECTIVE_DATE || '4 December 2026',
    termsVersion: E.TERMS_VERSION || '2026-12-04',
    returnPickupFee: int(E.RETURN_PICKUP_FEE, 0),     // ₹; 0 = free reverse pickup (what the site does today)
  },

  commerce: {
    holdMinutes: int(E.HOLD_MINUTES, 15),
    returnWindowDays: int(E.RETURN_WINDOW_DAYS, 7),
    freeShippingOverPaise: int(E.FREE_SHIPPING_OVER, 4999) * 100,
    shippingFeePaise: int(E.SHIPPING_FEE, 149) * 100,
    seedStock: int(E.SEED_STOCK, 25),
    demoPayments: bool(E.DEMO_PAYMENTS, !prod),    // never allowed in production
  },

  razorpay: {
    keyId: E.RAZORPAY_KEY_ID || '',
    keySecret: E.RAZORPAY_KEY_SECRET || '',
    webhookSecret: E.RAZORPAY_WEBHOOK_SECRET || '',
    base: E.RAZORPAY_API_BASE || 'https://api.razorpay.com',
  },

  email: {
    resendKey: E.RESEND_API_KEY || '',
    from: E.EMAIL_FROM || 'FIGLO <orders@figlo.in>',
    replyTo: E.EMAIL_REPLY_TO || E.SUPPORT_EMAIL || 'hello@figlo.in',
    base: E.RESEND_API_BASE || 'https://api.resend.com',
  },

  whatsapp: {
    token: E.WHATSAPP_ACCESS_TOKEN || '',
    phoneNumberId: E.WHATSAPP_PHONE_NUMBER_ID || '',
    appSecret: E.WHATSAPP_APP_SECRET || '',
    verifyToken: E.WHATSAPP_VERIFY_TOKEN || '',
    version: E.WHATSAPP_API_VERSION || 'v26.0',
    lang: E.WHATSAPP_TEMPLATE_LANG || 'en',
    base: E.WHATSAPP_API_BASE || 'https://graph.facebook.com',
  },

  shiprocket: {
    email: E.SHIPROCKET_EMAIL || '',
    password: E.SHIPROCKET_PASSWORD || '',
    webhookToken: E.SHIPROCKET_WEBHOOK_TOKEN || '',
    autoShip: bool(E.SHIPROCKET_AUTO_SHIP, false),  // true → book courier as soon as an order is paid
    defaultPickup: E.SHIPROCKET_PICKUP_LOCATION || 'Primary',
    base: E.SHIPROCKET_API_BASE || 'https://apiv2.shiprocket.in',
  },

  google: {
    clientIds: list(E.GOOGLE_CLIENT_IDS || E.GOOGLE_CLIENT_ID),
    mapsKey: E.GOOGLE_MAPS_API_KEY || '',
    placesKey: E.GOOGLE_PLACES_API_KEY || E.GOOGLE_MAPS_API_KEY || '',
    livePlaces: E.LIVE_PLACES !== 'off',
  },
  unsplashKey: E.UNSPLASH_ACCESS_KEY || '',

  ops: {
    alertWebhook: E.OPS_ALERT_WEBHOOK_URL || '',   // Slack or Google Chat incoming webhook
    sentryDsn: E.SENTRY_DSN || '',
    adminEmails: list(E.ADMIN_EMAILS).map(s => s.toLowerCase()),
    slow5xxThreshold: int(E.ALERT_5XX_PER_5MIN, 10),
    p95AlertMs: int(E.ALERT_P95_MS, 1500),
  },
};

config.has = {
  razorpay: !!(config.razorpay.keyId && config.razorpay.keySecret),
  razorpayWebhook: !!config.razorpay.webhookSecret,
  email: !!config.email.resendKey,
  whatsapp: !!(config.whatsapp.token && config.whatsapp.phoneNumberId),
  shiprocket: !!(config.shiprocket.email && config.shiprocket.password),
  google: config.google.clientIds.length > 0,
};

// ---------- validation ----------
const problems = [];
if (!config.db.url) problems.push('DATABASE_URL is required (PostgreSQL connection string).');
if (prod) {
  if (config.secret.length < 32) problems.push('APP_SECRET must be set to a random string of 32+ characters in production.');
  if (config.commerce.demoPayments) problems.push('DEMO_PAYMENTS cannot be on in production.');
  if (config.razorpay.keyId.startsWith('rzp_test') && !bool(E.ALLOW_TEST_PAYMENTS)) problems.push('Razorpay TEST keys in production. Set ALLOW_TEST_PAYMENTS=1 only for a staging site.');
} else if (!config.secret) {
  config.secret = 'local-dev-secret-not-for-production-0000';
}
config.problems = problems;

config.warnings = [
  !config.has.razorpay && 'Razorpay keys missing → checkout runs in demo mode (dev) or is disabled (production).',
  config.has.razorpay && !config.has.razorpayWebhook && 'RAZORPAY_WEBHOOK_SECRET missing → payments rely on browser verification + 5-minute reconciliation.',
  !config.has.email && 'RESEND_API_KEY missing → emails are logged, not sent.',
  !config.has.whatsapp && 'WhatsApp Cloud API not configured → WhatsApp messages are logged, not sent.',
  !config.has.shiprocket && 'Shiprocket not configured → shipping runs in MANUAL mode (enter AWB in admin).',
  !config.has.google && 'GOOGLE_CLIENT_IDS missing → "Continue with Google" is hidden.',
  !config.ops.alertWebhook && 'OPS_ALERT_WEBHOOK_URL missing → ops alerts only go to logs.',
  (!config.business.cin || !config.business.address || !config.business.supportPhone) && 'Legal footer incomplete: set BUSINESS_CIN, BUSINESS_ADDRESS and SUPPORT_PHONE (required disclosures under the E-Commerce Rules).',
  !config.business.gstin && 'BUSINESS_GSTIN missing → receipts are not GST tax invoices yet.',
].filter(Boolean);

module.exports = config;
