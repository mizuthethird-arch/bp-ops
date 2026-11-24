import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2/promise';

export interface ShareLinkRow {
  kind: string;
  ref_id: string;
  expires_at: Date;
}

/** Saves a share link under the hash of its token. The token itself is never stored. */
export async function insertShareLink(
  pool: DbPool,
  tokenHash: string,
  kind: string,
  refId: string,
  expiresAt: Date,
): Promise<void> {
  await pool.query('INSERT INTO share_links (token_hash, kind, ref_id, expires_at) VALUES (?, ?, ?, ?)', [
    tokenHash,
    kind,
    refId,
    expiresAt,
  ]);
}

/** The link stored under a token hash, or undefined. */
export async function findShareLink(pool: DbPool, tokenHash: string): Promise<ShareLinkRow | undefined> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT kind, ref_id, expires_at FROM share_links WHERE token_hash = ?',
    [tokenHash],
  );
  return rows[0] as ShareLinkRow | undefined;
}
