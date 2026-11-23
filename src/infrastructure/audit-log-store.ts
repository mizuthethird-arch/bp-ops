import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export interface AuditRow {
  id: string;
  venue_id: string;
  service: string;
  actor_kind: string | null;
  actor_id: string | null;
  action: string;
  entity: string | null;
  entity_id: string | null;
  data: Record<string, string>;
  ip_hash: string | null;
  request_id: string | null;
  created_at: Date;
}

/** A stored row as the API shows it: the ip hash stays in the database. */
export type AuditEntry = Omit<AuditRow, 'ip_hash'>;

export interface AuditFilter {
  venueId: string;
  actor?: string | undefined;
  entity?: string | undefined;
  action?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  after?: { createdAt: Date; id: string };
  limit: number;
}

/** Saves one audit row on the consumer's transaction. A row with the same id is ignored, so a repeat adds nothing. */
export async function insertAuditRow(tx: PoolConnection, row: AuditRow): Promise<void> {
  await tx.query(
    `INSERT IGNORE INTO audit_log
       (id, venue_id, service, actor_kind, actor_id, action, entity, entity_id, data, ip_hash, request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.venue_id,
      row.service,
      row.actor_kind,
      row.actor_id,
      row.action,
      row.entity,
      row.entity_id,
      JSON.stringify(row.data),
      row.ip_hash,
      row.request_id,
      row.created_at,
    ],
  );
}

/** The rows of one venue that match the filter, newest first by (created_at, id). It reads one row more than the limit, so the caller knows if another page exists. */
export async function listAuditRows(pool: DbPool, filter: AuditFilter): Promise<AuditEntry[]> {
  const where = ['venue_id = ?'];
  const params: unknown[] = [filter.venueId];
  const add = (condition: string, ...values: unknown[]): void => {
    where.push(condition);
    params.push(...values);
  };
  if (filter.actor !== undefined) add('actor_id = ?', filter.actor);
  if (filter.entity !== undefined) add('entity = ?', filter.entity);
  if (filter.action !== undefined) add('action = ?', filter.action);
  if (filter.from !== undefined) add('created_at >= ?', filter.from);
  if (filter.to !== undefined) add('created_at < ?', filter.to);
  if (filter.after !== undefined) add('(created_at, id) < (?, ?)', filter.after.createdAt, filter.after.id);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, venue_id, service, actor_kind, actor_id, action, entity, entity_id, data, request_id, created_at
     FROM audit_log WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`,
    [...params, filter.limit + 1],
  );
  return rows as unknown as AuditEntry[];
}
