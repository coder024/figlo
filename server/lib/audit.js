// Append-only audit trail. Request context (trace id, ip, user agent) is picked up automatically.
'use strict';
const log = require('./log');

async function audit(h, { actorType, actorId, action, entityType, entityId, before = null, after = null }) {
  const c = log.ctx();
  const type = actorType || (c.staff ? 'STAFF' : c.userId ? 'USER' : 'SYSTEM');
  await h.q(
    `INSERT INTO audit_logs (trace_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [c.traceId || null, type, actorId || c.userId || null, action, entityType, String(entityId),
      before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, c.ip || null, c.ua ? c.ua.slice(0, 300) : null]);
}

module.exports = { audit };
