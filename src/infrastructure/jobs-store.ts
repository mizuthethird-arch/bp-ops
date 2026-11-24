import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

export type JobStatus = 'running' | 'done' | 'failed';

export interface JobRun {
  name: string;
  run_key: string;
  status: JobStatus;
}

/**
 * Takes the (name, run_key) run for this runner: inserts it as running, or restarts it when it failed before.
 * Returns false when the run already exists as running or done, so only one runner works on it.
 */
export async function claimJob(pool: DbPool, name: string, runKey: string): Promise<boolean> {
  const [inserted] = await pool.query<ResultSetHeader>(
    "INSERT IGNORE INTO jobs (name, run_key, status, started_at) VALUES (?, ?, 'running', NOW(3))",
    [name, runKey],
  );
  if (inserted.affectedRows > 0) return true;
  const [restarted] = await pool.query<ResultSetHeader>(
    "UPDATE jobs SET status = 'running', started_at = NOW(3), finished_at = NULL, error = NULL WHERE name = ? AND run_key = ? AND status = 'failed'",
    [name, runKey],
  );
  return restarted.affectedRows > 0;
}

export async function findJob(pool: DbPool, name: string, runKey: string): Promise<JobRun | undefined> {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT name, run_key, status FROM jobs WHERE name = ? AND run_key = ?',
    [name, runKey],
  );
  return rows[0] as JobRun | undefined;
}

export async function finishJob(conn: PoolConnection, name: string, runKey: string): Promise<void> {
  await conn.query("UPDATE jobs SET status = 'done', finished_at = NOW(3) WHERE name = ? AND run_key = ?", [
    name,
    runKey,
  ]);
}

export async function failJob(pool: DbPool, name: string, runKey: string, error: string): Promise<void> {
  await pool.query(
    "UPDATE jobs SET status = 'failed', finished_at = NOW(3), error = ? WHERE name = ? AND run_key = ?",
    [error.slice(0, 500), name, runKey],
  );
}
