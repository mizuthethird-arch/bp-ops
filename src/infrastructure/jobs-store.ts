import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { madridDate } from '../domain/business-date.js';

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

export interface LastRun {
  name: string;
  status: JobStatus;
  last_run_at: Date;
}

/** The run of each job that started last. While it runs, last_run_at is its start. */
export async function listLastRuns(pool: DbPool): Promise<LastRun[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT name, status, COALESCE(finished_at, started_at) AS last_run_at
     FROM (SELECT jobs.*, ROW_NUMBER() OVER (PARTITION BY name ORDER BY started_at DESC, run_key DESC) AS newest FROM jobs) runs
     WHERE newest = 1`,
  );
  return rows as LastRun[];
}

export interface FinishedRun {
  name: string;
  status: 'done' | 'failed';
  started_at: Date;
  finished_at: Date;
}

/** Saves a run that another service did, one per job and Madrid day. */
export async function saveFinishedRun(pool: DbPool, run: FinishedRun): Promise<void> {
  await pool.query(
    `INSERT INTO jobs (name, run_key, status, started_at, finished_at) VALUES (?, ?, ?, ?, ?) AS report
     ON DUPLICATE KEY UPDATE status = report.status, started_at = report.started_at, finished_at = report.finished_at`,
    [run.name, madridDate(run.started_at), run.status, run.started_at, run.finished_at],
  );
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
