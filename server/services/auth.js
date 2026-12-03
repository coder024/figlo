// Identity: email+password, phone OTP (WhatsApp), Google Sign-In — all resolving to ONE user. Opaque, revocable sessions.
'use strict';
const crypto = require('crypto');
const { promisify } = require('util');
const config = require('../config');
const { db, tx } = require('../db');
const log = require('../lib/log');
const { audit } = require('../lib/audit');
const { fail, V, sha256, newId, rateLimit, clearLimit, safeEqual } = require('../lib/http');
const { notifyOtp } = require('./notify');
const google = require('../providers/google');
const queue = require('../lib/queue');
const { sendEmail } = require('../providers/email');

const scrypt = promisify(crypto.scrypt);
const SESSION_DAYS = 30;
const OTP_TTL_MIN = 5;

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt}$${key.toString('hex')}`;
}
async function checkPassword(pw, stored) {
  if (!stored) return false;
  const parts = stored.split('$');
  const [salt, hex] = parts.length === 3 ? [parts[1], parts[2]] : stored.split(':'); // also accepts v1 "salt:hex"
  if (!salt || !hex) return false;
  const key = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const want = Buffer.from(hex, 'hex');
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}
const DUMMY_HASH = 'scrypt$00000000000000000000000000000000$' + '0'.repeat(128);

const publicUser = (u, extra = {}) => u && ({
  id: u.id, name: u.name, email: u.email || '', phone: u.phone || '', role: u.role, brandId: u.brand_id || null,
  student: /\.(ac\.in|edu|edu\.in)$/i.test(String(u.email || '').split('@')[1] || ''), emailVerified: !!u.email_verified_at, phoneVerified: !!u.phone_verified_at,
  hasPassword: !!u.password_hash, google: !!u.google_sub, whatsappOptIn: u.whatsapp_opt_in, marketingOptIn: !!u.marketing_opt_in, consented: !!u.consent_at, ...extra,
});

// ───────────── sessions ─────────────
async function createSession(user, { client = 'web', ua, ip } = {}) {
  const token = newId(32);
  await db.q(`INSERT INTO sessions (user_id, token_hash, client, user_agent, ip, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '${SESSION_DAYS} days')`,
    [user.id, sha256(token), client === 'app' ? 'app' : 'web', String(ua || '').slice(0, 300), ip || null]);
  return { token, maxAge: SESSION_DAYS * 86400 };
}

async function sessionUser(token) {
  if (!token || token.length < 20 || token.length > 100) return null;
  const row = await db.one(
    `SELECT s.id AS session_id, s.last_seen_at, u.* FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active`, [sha256(token)]);
  if (!row) return null;
  if (Date.now() - new Date(row.last_seen_at).getTime() > 10 * 60e3) db.q('UPDATE sessions SET last_seen_at=now() WHERE id=$1', [row.session_id]).catch(() => {});
  return row;
}

const revokeSession = token => db.q('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL', [sha256(token)]);
const revokeAll = userId => db.q('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [userId]);

// Founder / ops bootstrap: emails listed in ADMIN_EMAILS become ADMIN on sign-in.
async function maybePromote(u) {
  if (u.role === 'CUSTOMER' && u.email && u.email_verified_at && config.ops.adminEmails.includes(u.email.toLowerCase())) {
    const up = await db.one(`UPDATE users SET role='ADMIN', updated_at=now() WHERE id=$1 RETURNING *`, [u.id]);
    await audit(db, { actorType: 'SYSTEM', action: 'USER_PROMOTED_ADMIN', entityType: 'USER', entityId: u.id, after: { email: u.email } });
    return up;
  }
  return u;
}

// ───────────── email + password ─────────────
function checkStrength(pw) {
  if (pw.length < 8 || pw.length > 128 || !/[0-9]/.test(pw) || !/[A-Za-z]/.test(pw)) fail(400, 'Password needs 8+ characters with letters and a number', 'WEAK_PASSWORD');
}

const needConsent = consent => { if (consent !== true) fail(400, 'Please tick the box to agree to the Terms and Privacy Policy (you must be 18 or older).', 'CONSENT_REQUIRED'); };
const CONSENT_SQL = `consent_at = COALESCE(consent_at, now()), consent_version = COALESCE(consent_version, '${String(config.business.termsVersion).replace(/'/g, '')}')`;

async function signup({ name, email, password, consent, marketing }) {
  needConsent(consent);
  const n = V.str(name, 60), e = V.email(email), pw = String(password || '');
  if (!n) fail(400, 'Please enter your name');
  if (!e) fail(400, 'Please enter a valid email');
  checkStrength(pw);
  const hash = await hashPassword(pw);
  try {
    const u = await db.one(`INSERT INTO users (name, email, password_hash, consent_at, consent_version, marketing_opt_in) VALUES ($1,$2,$3, now(), $4, $5) RETURNING *`, [n, e, hash, config.business.termsVersion, marketing === true]);
    await audit(db, { actorType: 'USER', actorId: u.id, action: 'AUTH_SIGNUP_EMAIL', entityType: 'USER', entityId: u.id });
    return u;
  } catch (err) {
    if (err.code === '23505') fail(409, 'An account with this email already exists — log in instead', 'EMAIL_TAKEN');
    throw err;
  }
}

async function login({ email, password }, ip) {
  const e = V.email(email);
  if (!e) fail(400, 'Please enter a valid email');
  rateLimit('login-ip', ip, 30, 15 * 60e3);
  rateLimit('login', ip + '|' + e, 6, 15 * 60e3);
  const u = await db.one('SELECT * FROM users WHERE lower(email)=$1', [e]);
  const ok = await checkPassword(String(password || ''), u ? u.password_hash || DUMMY_HASH : DUMMY_HASH); // constant work whether or not the user exists
  if (!u || !ok || !u.password_hash) {
    await audit(db, { actorType: 'USER', actorId: u ? u.id : null, action: 'AUTH_LOGIN_FAILED', entityType: 'USER', entityId: u ? u.id : e });
    fail(401, u && !u.password_hash ? 'This account uses Google or phone sign-in. Use that option instead.' : 'Email or password is incorrect', 'BAD_LOGIN');
  }
  if (!u.is_active) fail(403, 'This account has been disabled. Contact support.', 'DISABLED');
  clearLimit('login', ip + '|' + e);
  await audit(db, { actorType: 'USER', actorId: u.id, action: 'AUTH_LOGIN_EMAIL', entityType: 'USER', entityId: u.id });
  if (!u.password_hash.startsWith('scrypt$')) await db.q('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await hashPassword(String(password))]);
  return maybePromote(u);
}

async function changePassword(user, { current, next }) {
  const u = await db.one('SELECT * FROM users WHERE id=$1', [user.id]);
  if (u.password_hash && !(await checkPassword(String(current || ''), u.password_hash))) fail(401, 'Current password is incorrect');
  checkStrength(String(next || ''));
  await db.q('UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1', [u.id, await hashPassword(String(next))]);
  await audit(db, { action: 'AUTH_PASSWORD_CHANGED', entityType: 'USER', entityId: u.id });
}

// ───────────── phone OTP over WhatsApp ─────────────
const otpHash = (phone, code) => crypto.createHmac('sha256', config.secret).update(`otp:${phone}:${code}`).digest('hex');

async function sendOtp(phoneRaw, ip) {
  const phone = V.phoneIN(phoneRaw);
  if (!phone) fail(400, 'Enter a valid 10-digit Indian mobile number');
  rateLimit('otp-ip', ip, 10, 60 * 60e3);
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  const ref = newId(6);
  await tx(async t => {
    const cur = await t.one('SELECT * FROM otp_challenges WHERE phone=$1 FOR UPDATE', [phone]);
    if (cur && Date.now() - new Date(cur.last_sent_at).getTime() < 45e3) fail(429, 'Please wait a few seconds before asking for another code', 'OTP_COOLDOWN');
    const windowFresh = !cur || Date.now() - new Date(cur.window_start).getTime() > 3600e3;
    if (!windowFresh && cur.sends_in_window >= 5) fail(429, 'Too many codes requested for this number. Try again in an hour.', 'OTP_LIMIT');
    await t.q(
      `INSERT INTO otp_challenges (phone, code_hash, attempts, expires_at, last_sent_at, window_start, sends_in_window)
       VALUES ($1,$2,0, now() + interval '${OTP_TTL_MIN} minutes', now(), now(), 1)
       ON CONFLICT (phone) DO UPDATE SET code_hash=EXCLUDED.code_hash, attempts=0, expires_at=EXCLUDED.expires_at, last_sent_at=now(),
         window_start = CASE WHEN $3 THEN now() ELSE otp_challenges.window_start END,
         sends_in_window = CASE WHEN $3 THEN 1 ELSE otp_challenges.sends_in_window + 1 END`,
      [phone, otpHash(phone, code), windowFresh]);
    await notifyOtp(t, phone, code, ref);
  });
  await audit(db, { actorType: 'SYSTEM', action: 'AUTH_OTP_SENT', entityType: 'PHONE', entityId: phone.slice(0, 5) + '•••' + phone.slice(-3) });
  const res = { sent: true, phone, channel: 'WhatsApp', expiresInSec: OTP_TTL_MIN * 60 };
  if (!config.has.whatsapp && !config.prod) { res.devCode = code; log.info('dev_otp', { phone, code }); }
  return res;
}

async function verifyOtp(phoneRaw, codeRaw, currentUser, consent) {
  const phone = V.phoneIN(phoneRaw), code = String(codeRaw || '').replace(/\D/g, '');
  if (!phone || code.length !== 6) fail(400, 'Enter the 6-digit code');
  if (!currentUser && !(await db.one('SELECT 1 AS x FROM users WHERE phone=$1', [phone]))) needConsent(consent); // new account → consent first, before the code is used up
  const ok = await tx(async t => {
    const c = await t.one('SELECT * FROM otp_challenges WHERE phone=$1 FOR UPDATE', [phone]);
    if (!c || new Date(c.expires_at) < new Date()) fail(400, 'This code has expired. Request a new one.', 'OTP_EXPIRED');
    if (c.attempts >= 5) { await t.q('DELETE FROM otp_challenges WHERE phone=$1', [phone]); return 'LOCKED'; }
    if (!safeEqual(c.code_hash, otpHash(phone, code))) { await t.q('UPDATE otp_challenges SET attempts=attempts+1 WHERE phone=$1', [phone]); return 'WRONG'; }
    await t.q('DELETE FROM otp_challenges WHERE phone=$1', [phone]); // single use
    return 'OK';
  });
  if (ok === 'LOCKED') fail(429, 'Too many wrong attempts. Request a new code.', 'OTP_LOCKED');
  if (ok === 'WRONG') fail(401, 'That code is not right', 'OTP_WRONG');

  const owner = await db.one('SELECT * FROM users WHERE phone=$1', [phone]);
  if (currentUser) {
    // Linking a phone to the signed-in account.
    if (owner && owner.id !== currentUser.id) fail(409, 'This number is already linked to another FIGLO account', 'PHONE_TAKEN');
    const u = await db.one('UPDATE users SET phone=$2, phone_verified_at=now(), updated_at=now() WHERE id=$1 RETURNING *', [currentUser.id, phone]);
    await audit(db, { action: 'AUTH_PHONE_LINKED', entityType: 'USER', entityId: u.id });
    return { user: u, linked: true };
  }
  if (owner) {
    if (!owner.is_active) fail(403, 'This account has been disabled. Contact support.');
    const u = await db.one('UPDATE users SET phone_verified_at=now(), updated_at=now() WHERE id=$1 RETURNING *', [owner.id]);
    await audit(db, { actorType: 'USER', actorId: u.id, action: 'AUTH_LOGIN_OTP', entityType: 'USER', entityId: u.id });
    return { user: await maybePromote(u) };
  }
  const u = await db.one(`INSERT INTO users (phone, phone_verified_at, consent_at, consent_version) VALUES ($1, now(), now(), $2) RETURNING *`, [phone, config.business.termsVersion]);
  await audit(db, { actorType: 'USER', actorId: u.id, action: 'AUTH_SIGNUP_OTP', entityType: 'USER', entityId: u.id });
  return { user: u, created: true };
}

// ───────────── Google ─────────────
async function googleSignIn(credential, currentUser, consent) {
  if (!config.has.google) fail(400, 'Google sign-in is not enabled');
  let g;
  try { g = await google.verifyIdToken(credential); } catch (err) { fail(401, 'Google sign-in failed: ' + err.message, 'GOOGLE_FAILED'); }
  const bySub = await db.one('SELECT * FROM users WHERE google_sub=$1', [g.sub]);
  if (currentUser) {
    if (bySub && bySub.id !== currentUser.id) fail(409, 'This Google account is linked to another FIGLO account');
    const u = await db.one(`UPDATE users SET google_sub=$2, email=COALESCE(email,$3), email_verified_at = CASE WHEN lower(email)=$3 OR email IS NULL THEN COALESCE(email_verified_at, now()) ELSE email_verified_at END, updated_at=now() WHERE id=$1 RETURNING *`, [currentUser.id, g.sub, g.email]);
    await audit(db, { action: 'AUTH_GOOGLE_LINKED', entityType: 'USER', entityId: u.id });
    return { user: u, linked: true };
  }
  let u = bySub;
  if (!u && g.email) {
    // Google has verified this email, so it is safe to link to an existing account with the same email.
    const pre = await db.one('SELECT * FROM users WHERE lower(email)=$1', [g.email]);
    if (pre) {
      // If that account's email was never verified, someone else may have registered it first: Google proves ownership,
      // so drop the unverified password and sign out every other session (prevents account pre-hijacking).
      const unverified = !pre.email_verified_at;
      u = await db.one(`UPDATE users SET google_sub=$2, email_verified_at=COALESCE(email_verified_at, now()), name=CASE WHEN name='' THEN $3 ELSE name END,
                        password_hash = CASE WHEN $4 THEN NULL ELSE password_hash END, updated_at=now() WHERE id=$1 RETURNING *`, [pre.id, g.sub, g.name, unverified]);
      if (unverified) await revokeAll(pre.id);
      await audit(db, { actorType: 'USER', actorId: u.id, action: 'AUTH_GOOGLE_LINKED_BY_EMAIL', entityType: 'USER', entityId: u.id, after: { resetUnverifiedPassword: unverified } });
    }
  }
  if (!u) {
    needConsent(consent);
    u = await db.one(`INSERT INTO users (name, email, email_verified_at, google_sub, consent_at, consent_version) VALUES ($1,$2, CASE WHEN $2::text IS NULL THEN NULL ELSE now() END, $3, now(), $4) RETURNING *`, [g.name, g.email, g.sub, config.business.termsVersion]);
    await audit(db, { actorType: 'USER', actorId: u.id, action: 'AUTH_SIGNUP_GOOGLE', entityType: 'USER', entityId: u.id });
    return { user: await maybePromote(u), created: true };
  }
  if (!u.is_active) fail(403, 'This account has been disabled. Contact support.');
  await audit(db, { actorType: 'USER', actorId: u.id, action: 'AUTH_LOGIN_GOOGLE', entityType: 'USER', entityId: u.id });
  return { user: await maybePromote(u) };
}

// ───────────── email verification ─────────────
const verifyToken = (userId, email, exp) => crypto.createHmac('sha256', config.secret).update(`verify:${userId}:${email}:${exp}`).digest('base64url');

async function sendVerifyEmail(user) {
  if (!user.email || user.email_verified_at) return { sent: false };
  rateLimit('verify-email', user.id, 3, 3600e3);
  const exp = Date.now() + 2 * 864e5;
  const link = `${config.appUrl}/api/auth/verify-email?u=${user.id}&e=${exp}&t=${verifyToken(user.id, user.email.toLowerCase(), exp)}`;
  await queue.enqueue(db, 'email.verify', { to: user.email, name: user.name, link }, { maxAttempts: 4 });
  return { sent: true };
}

async function confirmEmail({ u, e, t }) {
  const id = V.uuid(u), exp = +e;
  if (!id || !exp || exp < Date.now()) return false;
  const user = await db.one('SELECT * FROM users WHERE id=$1', [id]);
  if (!user || !user.email || !safeEqual(verifyToken(id, user.email.toLowerCase(), exp), t)) return false;
  await db.q('UPDATE users SET email_verified_at=COALESCE(email_verified_at, now()), updated_at=now() WHERE id=$1', [id]);
  await audit(db, { actorType: 'USER', actorId: id, action: 'AUTH_EMAIL_VERIFIED', entityType: 'USER', entityId: id });
  await maybePromote(await db.one('SELECT * FROM users WHERE id=$1', [id]));
  return true;
}

queue.register('email.verify', async ({ to, name, link }) => {
  await sendEmail({ to, subject: 'Confirm your email for FIGLO', idempotencyKey: 'verify-' + sha256(link).slice(0, 40),
    html: `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:auto;padding:30px;color:#111010"><h2 style="letter-spacing:-.03em">FIGLO<span style="color:#e8b4c4">✦</span></h2>
      <p>Hi ${String(name || 'there').replace(/[<>&]/g, '')}, please confirm this is your email so we can send order updates and unlock student offers.</p>
      <p><a href="${link}" style="display:inline-block;background:#111010;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600">Confirm email →</a></p>
      <p style="font-size:12px;color:#8a8178">This link expires in 48 hours. If you didn’t create a FIGLO account, ignore this email.</p></div>` });
});

async function updateProfile(user, body) {
  const sets = [], vals = [user.id];
  if (body.name !== undefined) { const n = V.str(body.name, 60); if (!n) fail(400, 'Name cannot be empty'); vals.push(n); sets.push(`name=$${vals.length}`); }
  if (body.email !== undefined && !user.email) {
    const e = V.email(body.email); if (!e) fail(400, 'Please enter a valid email');
    vals.push(e); sets.push(`email=$${vals.length}`, 'email_verified_at=NULL');
  }
  if (body.whatsappOptIn !== undefined) { vals.push(!!body.whatsappOptIn); sets.push(`whatsapp_opt_in=$${vals.length}`); }
  if (body.marketingOptIn !== undefined) { vals.push(!!body.marketingOptIn); sets.push(`marketing_opt_in=$${vals.length}`); }
  if (!sets.length) return user;
  try {
    return await db.one(`UPDATE users SET ${sets.join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`, vals);
  } catch (err) {
    if (err.code === '23505') fail(409, 'That email is used by another account');
    throw err;
  }
}

module.exports = { CONSENT_SQL, sendVerifyEmail, confirmEmail, hashPassword, checkPassword, publicUser, createSession, sessionUser, revokeSession, revokeAll, signup, login, changePassword, sendOtp, verifyOtp, googleSignIn, updateProfile, maybePromote };
