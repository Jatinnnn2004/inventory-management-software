/**
 * Write an entry to the persistent audit_logs table.
 */
function logAudit(db, { actor = null, action, entityType, entityId = '', details = {} }) {
  db.prepare(
    `INSERT INTO audit_logs (actor_id, actor_username, actor_role, action, entity_type, entity_id, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    actor?.id || null,
    actor?.username || 'system',
    actor?.role || 'system',
    String(action),
    String(entityType),
    String(entityId ?? ''),
    JSON.stringify(details || {})
  );
}

module.exports = { logAudit };
