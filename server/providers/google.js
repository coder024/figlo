// Verifies Google Sign-In ID tokens locally (RS256 signature against Google's published keys). No SDK required.
'use strict';
const crypto = require('crypto');
const config = require('../config');

let jwks = { keys: [], at: 0, maxAge: 0 };

async function keys() {
  if (jwks.keys.length && Date.now() - jwks.at < jwks.maxAge) return jwks.keys;
  const r = await fetch(process.env.GOOGLE_CERTS_URL || 'https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Could not fetch Google signing keys');
  const m = (r.headers.get('cache-control') || '').match(/max-age=(\d+)/);
  jwks = { keys: (await r.json()).keys || [], at: Date.now(), maxAge: (m ? +m[1] : 3600) * 1000 };
  return jwks.keys;
}

async function verifyIdToken(idToken) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('Malformed Google token');
  const [h, p, s] = parts;
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (header.alg !== 'RS256') throw new Error('Unexpected token algorithm');
  let jwk = (await keys()).find(k => k.kid === header.kid);
  if (!jwk) { jwks.at = 0; jwk = (await keys()).find(k => k.kid === header.kid); }
  if (!jwk) throw new Error('Unknown Google signing key');
  const ok = crypto.createVerify('RSA-SHA256').update(`${h}.${p}`).verify(crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('Invalid Google token signature');
  const now = Math.floor(Date.now() / 1000);
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss)) throw new Error('Wrong token issuer');
  if (!config.google.clientIds.includes(payload.aud)) throw new Error('Token was issued for a different app');
  if (!payload.exp || payload.exp < now - 30) throw new Error('Google token expired');
  if (!payload.sub) throw new Error('Token has no subject');
  return { sub: payload.sub, email: payload.email_verified ? String(payload.email).toLowerCase() : null, name: payload.name || '', picture: payload.picture || null };
}

module.exports = { verifyIdToken };
