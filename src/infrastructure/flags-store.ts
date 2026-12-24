import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

export interface FeatureFlag {
  key: string;
  enabled: boolean;
}

const toFlag = (row: RowDataPacket): FeatureFlag => ({ key: String(row['key']), enabled: Boolean(row['enabled']) });

/** The flags of one venue, ordered by key. A venue without rows has no flags. */
export async function listFlags(pool: DbPool, venueId: string): Promise<FeatureFlag[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT `key`, enabled FROM feature_flags WHERE venue_id = ? ORDER BY `key`',
    [venueId],
  );
  return rows.map(toFlag);
}

export async function lockFlag(tx: PoolConnection, venueId: string, key: string): Promise<FeatureFlag | null> {
  const [rows] = await tx.query<RowDataPacket[]>(
    'SELECT `key`, enabled FROM feature_flags WHERE venue_id = ? AND `key` = ? FOR UPDATE',
    [venueId, key],
  );
  return rows[0] ? toFlag(rows[0]) : null;
}

export async function updateFlag(
  tx: PoolConnection,
  venueId: string,
  { key, enabled }: FeatureFlag,
  updatedBy: string,
  at: Date,
): Promise<void> {
  await tx.query(
    'UPDATE feature_flags SET enabled = ?, updated_by = ?, updated_at = ? WHERE venue_id = ? AND `key` = ?',
    [enabled, updatedBy, at, venueId, key],
  );
}
