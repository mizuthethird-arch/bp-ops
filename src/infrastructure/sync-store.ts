import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2/promise';

export interface SyncRow {
  id: string;
  venue_id: string;
  staff_id: string;
  kind: string;
  order_id: string;
  to_status: string;
  tapped_at: Date;
  result: 'applied' | 'conflict';
  status: string | null;
  created_at: Date;
}

export async function findSyncOp(
  pool: DbPool,
  venueId: string,
  id: string,
): Promise<Pick<SyncRow, 'result' | 'status'> | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT result, status FROM sync_ops WHERE id = ? AND venue_id = ?',
    [id, venueId],
  );
  return (rows[0] as Pick<SyncRow, 'result' | 'status'> | undefined) ?? null;
}

export const insertSyncOp = (pool: DbPool, row: SyncRow) => pool.query('INSERT IGNORE INTO sync_ops SET ?', [row]);

export const deleteSyncOps = (pool: DbPool, before: Date) =>
  pool.query('DELETE FROM sync_ops WHERE created_at < ?', [before]);
