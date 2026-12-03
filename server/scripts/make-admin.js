// Usage: npm run make-admin -- founder@figlo.in        (or a phone: +919876543210)
// Promotes an existing account to ADMIN. Run it once from Render → Shell after you sign up on the site.
'use strict';
const { db, pool } = require('../db');
const { audit } = require('../lib/audit');
(async () => {
  const who = (process.argv[2] || '').trim();
  if (!who) { console.error('Give an email or +91 phone: npm run make-admin -- you@figlo.in'); process.exit(1); }
  const u = await db.one(`UPDATE users SET role='ADMIN', updated_at=now() WHERE lower(email)=lower($1) OR phone=$1 RETURNING id, name, email, phone`, [who]);
  if (!u) { console.error('No account found for ' + who + '. Sign up on the website first.'); process.exit(1); }
  await audit(db, { actorType: 'SYSTEM', actorId: 'cli', action: 'USER_PROMOTED_ADMIN', entityType: 'USER', entityId: u.id, after: { via: 'make-admin' } });
  console.log(`✓ ${u.name || u.email || u.phone} is now an ADMIN. Open /admin.`);
  await pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
