// Grievance redressal (Consumer Protection E-Commerce Rules) and data-principal requests (DPDP Act 2023).
// Every ticket gets a number, an acknowledgement email, a 48h acknowledgement deadline and a resolution deadline.
'use strict';
const config = require('../config');
const { db, tx } = require('../db');
const queue = require('../lib/queue');
const { audit } = require('../lib/audit');
const { alert } = require('../lib/alerts');
const { fail, V } = require('../lib/http');
const { sendEmail } = require('../providers/email');

const KINDS = {
  GRIEVANCE: { prefix: 'GR', label: 'Consumer grievance', resolveDays: 30 },
  DATA_ACCESS: { prefix: 'DP', label: 'Access my personal data', resolveDays: 30 },
  DATA_CORRECTION: { prefix: 'DP', label: 'Correct my personal data', resolveDays: 30 },
  DATA_ERASURE: { prefix: 'DP', label: 'Erase my personal data / delete account', resolveDays: 30 },
  CONSENT_WITHDRAWAL: { prefix: 'DP', label: 'Withdraw consent', resolveDays: 30 },
  NOMINATION: { prefix: 'DP', label: 'Nominate a person to act for me', resolveDays: 30 },
};
const ACK_HOURS = { GRIEVANCE: 48 }; // privacy / data requests: 24h
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function create(user, b) {
  const kind = KINDS[b.kind] ? b.kind : 'GRIEVANCE';
  const name = V.str(b.name || (user && user.name), 80), email = V.email(b.email || (user && user.email));
  const subject = V.str(b.subject, 140) || KINDS[kind].label, details = V.str(b.details, 4000);
  if (!name) fail(400, 'Please enter your name');
  if (!email) fail(400, 'Please enter a valid email so we can reply');
  if (details.length < 10) fail(400, 'Please describe the issue (10+ characters)');
  const orderNo = V.str(b.order, 30) || null;
  const t = await tx(async h => {
    const seq = await h.one(`SELECT nextval('ticket_seq') AS n`);
    const ackH = ACK_HOURS[kind] || 24;
    const row = await h.one(
      `INSERT INTO tickets (number, kind, user_id, name, email, phone, order_number, subject, details, ack_due_at, due_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + ($10::int * interval '1 hour'), now() + ($11::int * interval '1 day')) RETURNING *`,
      [`${KINDS[kind].prefix}-${seq.n}`, kind, user ? user.id : null, name, email, V.phoneIN(b.phone) || (user && user.phone) || null, orderNo, subject, details, ackH, KINDS[kind].resolveDays]);
    await audit(h, { action: 'TICKET_CREATED', entityType: 'TICKET', entityId: row.number, after: { kind, orderNo } });
    await queue.enqueue(h, 'ticket.ack', { id: row.id }, { dedupKey: 'ticket-ack:' + row.id });
    return row;
  });
  alert('ticket-' + t.number, `New ${KINDS[kind].label.toLowerCase()} ${t.number}${orderNo ? ' (order ' + orderNo + ')' : ''} — acknowledge within ${ACK_HOURS[kind] || 24}h`, { level: kind === 'GRIEVANCE' ? 'warn' : 'info', everyMs: 0 });
  return { number: t.number, kind, dueAt: t.due_at };
}

queue.register('ticket.ack', async ({ id }) => {
  const t = await db.one('SELECT * FROM tickets WHERE id=$1', [id]);
  if (!t) return;
  const b = config.business;
  await sendEmail({
    to: t.email, subject: `We've received your request · ${t.number}`, idempotencyKey: 'ticket-ack-' + t.id,
    html: `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;padding:28px;color:#111010"><h2 style="letter-spacing:-.03em">FIGLO<span style="color:#e8b4c4">✦</span></h2>
      <p>Hi ${esc(t.name)},</p><p>We have registered your ${esc(KINDS[t.kind].label.toLowerCase())}. Your ticket number is <b>${esc(t.number)}</b>.</p>
      <p><b>Subject:</b> ${esc(t.subject)}${t.order_number ? `<br><b>Order:</b> ${esc(t.order_number)}` : ''}</p>
      <p>We will resolve it by <b>${new Date(t.due_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric' })}</b> at the latest and keep you updated. Please quote ${esc(t.number)} in any reply.</p>
      <p style="font-size:12px;color:#8a8178">Grievance Officer: ${esc(b.grievanceOfficer)}, ${esc(b.legalName)} · ${esc(b.grievanceEmail)}${b.address ? '<br>' + esc(b.address) : ''}<br>If you are not satisfied, you may also approach the National Consumer Helpline (1915 · consumerhelpline.gov.in).</p></div>`,
  });
  await db.q(`UPDATE tickets SET status = CASE WHEN status='OPEN' THEN 'ACKNOWLEDGED' ELSE status END, acknowledged_at = COALESCE(acknowledged_at, now()), updated_at=now() WHERE id=$1`, [id]);
});

const list = q => db.all(`SELECT * FROM tickets WHERE ${q.get('all') ? 'TRUE' : `status NOT IN ('RESOLVED','REJECTED')`} ORDER BY due_at LIMIT 300`);

async function update(actor, ref, b) {
  const status = ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'REJECTED'].includes(b.status) ? b.status : fail(400, 'Choose a status');
  const resolution = V.str(b.resolution, 2000);
  if (['RESOLVED', 'REJECTED'].includes(status) && resolution.length < 5) fail(400, 'Write the resolution the customer will receive');
  const t = await db.one(`UPDATE tickets SET status=$2, resolution=COALESCE(NULLIF($3,''), resolution), acknowledged_at=COALESCE(acknowledged_at, now()),
      resolved_at = CASE WHEN $2 IN ('RESOLVED','REJECTED') THEN now() ELSE resolved_at END, updated_at=now() WHERE id=$1 OR number=$4 RETURNING *`, [V.uuid(ref), status, resolution, ref]);
  if (!t) fail(404, 'Ticket not found');
  await audit(db, { action: 'TICKET_UPDATED', entityType: 'TICKET', entityId: t.number, after: { status, resolution } });
  if (['RESOLVED', 'REJECTED'].includes(status)) await queue.enqueue(db, 'ticket.resolved', { id: t.id }, { dedupKey: `ticket-res:${t.id}:${Date.now()}` });
  return t;
}

queue.register('ticket.resolved', async ({ id }) => {
  const t = await db.one('SELECT * FROM tickets WHERE id=$1', [id]);
  if (!t) return;
  await sendEmail({ to: t.email, subject: `Update on ${t.number}: ${t.status === 'RESOLVED' ? 'resolved' : 'closed'}`, idempotencyKey: `ticket-res-${t.id}-${t.status}`,
    html: `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;padding:28px;color:#111010"><h2>FIGLO<span style="color:#e8b4c4">✦</span></h2><p>Hi ${esc(t.name)},</p><p>Your ticket <b>${esc(t.number)}</b> (${esc(t.subject)}) is now <b>${t.status === 'RESOLVED' ? 'resolved' : 'closed'}</b>.</p><p style="white-space:pre-wrap">${esc(t.resolution)}</p><p style="font-size:12px;color:#8a8178">Not satisfied? Reply to this email or write to ${esc(config.business.grievanceEmail)}. You can also approach the National Consumer Helpline (1915 · consumerhelpline.gov.in).</p></div>` });
});

// Watchdog: escalate tickets close to their acknowledgement or resolution deadline.
async function sweep() {
  const ack = await db.all(`UPDATE tickets SET ack_alerted=TRUE WHERE status='OPEN' AND NOT ack_alerted AND ack_due_at < now() + interval '6 hours' RETURNING number`);
  for (const t of ack) alert('ticket-ack-' + t.number, `Ticket ${t.number} has not been acknowledged — deadline within 6 hours`, { level: 'critical', everyMs: 0 });
  const due = await db.all(`UPDATE tickets SET due_alerted=TRUE WHERE status NOT IN ('RESOLVED','REJECTED') AND NOT due_alerted AND due_at < now() + interval '3 days' RETURNING number, due_at`);
  for (const t of due) alert('ticket-due-' + t.number, `Ticket ${t.number} must be resolved by ${new Date(t.due_at).toDateString()}`, { level: 'critical', everyMs: 0 });
  return { ack: ack.length, due: due.length };
}

module.exports = { KINDS, create, list, update, sweep };
