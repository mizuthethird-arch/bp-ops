import { consume, type Broker, type Consumer, type DbPool, type EventEnvelope } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { insertAuditRow, type AuditRow } from '../infrastructure/audit-log-store.js';

const QUEUE = 'ops.events';
const BINDINGS = ['audit.#', 'staff.signed_in', 'device.revoked'];

function toAuditRow(event: EventEnvelope): AuditRow | undefined {
  const common = {
    id: event.id,
    venue_id: event.venue_id,
    service: event.producer,
    created_at: new Date(event.occurred_at),
  };
  switch (event.type) {
    case 'audit.entry':
      return { ...common, ...event.data };
    case 'staff.signed_in':
      return {
        ...common,
        actor_kind: 'staff',
        actor_id: event.data.staff_id,
        action: event.type,
        entity: 'device',
        entity_id: event.data.device_id,
        data: { method: event.data.method, surface: event.data.surface },
        ip_hash: null,
        request_id: null,
      };
    case 'device.revoked':
      return {
        ...common,
        actor_kind: 'staff',
        actor_id: event.data.revoked_by,
        action: event.type,
        entity: 'device',
        entity_id: event.data.device_id,
        data: {},
        ip_hash: null,
        request_id: null,
      };
    default:
      return undefined;
  }
}

/** Stores an audit.entry, staff.signed_in or device.revoked event as one ops.audit_log row. Any other event is ignored. */
export async function handleAuditEvent(event: EventEnvelope, tx: PoolConnection): Promise<void> {
  const row = toAuditRow(event);
  if (row) await insertAuditRow(tx, row);
}

/** Starts the ops.events queue bound to audit.#, staff.signed_in and device.revoked; each message becomes one audit_log row. */
export function startAuditConsumer(pool: DbPool, broker: Broker, onError: (error: unknown) => void): Promise<Consumer> {
  return consume({
    broker,
    pool,
    queue: QUEUE,
    bindings: BINDINGS,
    handler: handleAuditEvent,
    onError,
  });
}
