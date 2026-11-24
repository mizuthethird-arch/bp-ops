import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2/promise';

export interface FeatureFlag {
  key: string;
  enabled: boolean;
}

/** The flags of one venue, ordered by key. A venue without rows has no flags. */
export async function listFlags(pool: DbPool, venueId: string): Promise<FeatureFlag[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT `key`, enabled FROM feature_flags WHERE venue_id = ? ORDER BY `key`',
    [venueId],
  );
  return rows.map((row) => ({ key: String(row['key']), enabled: Boolean(row['enabled']) }));
}
