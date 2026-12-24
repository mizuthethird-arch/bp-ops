import type { DbPool } from '@barpraza/service-kit';
import type { ResultSetHeader } from 'mysql2';

/** Deletes the audit entries older than 12 months. */
export async function forgetOldAudit(pool: DbPool, now = new Date()): Promise<{ auditEntries: number }> {
  const [result] = await pool.query<ResultSetHeader>(
    'DELETE FROM audit_log WHERE created_at < DATE_SUB(?, INTERVAL 12 MONTH)',
    [now],
  );
  return { auditEntries: result.affectedRows };
}
