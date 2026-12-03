import { AuditEvent } from './models.js';

/**
 * Records a master-data change. `changes` maps field names to { from, to }.
 * Never put passwords, tokens or raw HR rows in an audit event.
 */
export function recordAudit({ actor, action, entity, entityId, changes, reason, importRun }) {
  return AuditEvent.create({ actor, action, entity, entityId, changes, reason, importRun });
}

/** Lists { field: { from, to } } for the fields whose values differ. */
export function diffFields(before, after, fields) {
  const changes = {};
  for (const field of fields) {
    if (!(field in after)) continue;
    const from = before?.[field] ?? null;
    const to = after[field] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}
