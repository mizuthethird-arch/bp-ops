import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2/promise';

export interface ExportRow {
  id: string;
  venue_id: string;
  kind: string;
  status: 'pending' | 'ready' | 'failed';
  s3_key: string;
  requested_by: string;
  expires_at: Date | null;
}

/** Saves a new export as pending. */
export async function insertExport(pool: DbPool, row: Omit<ExportRow, 'status' | 'expires_at'>): Promise<void> {
  await pool.query(
    "INSERT INTO exports (id, venue_id, kind, status, s3_key, requested_by) VALUES (?, ?, ?, 'pending', ?, ?)",
    [row.id, row.venue_id, row.kind, row.s3_key, row.requested_by],
  );
}

/** Sets the status of an export and the time its signed URL stops working. */
export async function setExportStatus(
  pool: DbPool,
  id: string,
  status: 'ready' | 'failed',
  expiresAt: Date | null,
): Promise<void> {
  await pool.query('UPDATE exports SET status = ?, expires_at = ? WHERE id = ?', [status, expiresAt, id]);
}

/** One export of a venue, or undefined when the id is unknown or belongs to another venue. */
export async function findExport(pool: DbPool, venueId: string, id: string): Promise<ExportRow | undefined> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM exports WHERE id = ? AND venue_id = ?', [
    id,
    venueId,
  ]);
  return rows[0] as ExportRow | undefined;
}
