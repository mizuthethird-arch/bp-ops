import { withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import { claimJob, failJob, findJob, finishJob, type JobRun } from '../infrastructure/jobs-store.js';

export const JOB_NAME = 'close-business-day';

/**
 * Closes one business date exactly once. The run is marked done in the same transaction that writes
 * business_day.closed to the outbox; ordering, reports and fiscal react to that event.
 * Returns the existing run when another call already claimed the date.
 */
export async function closeBusinessDay(
  pool: DbPool,
  outbox: Pick<Outbox, 'enqueue'>,
  venueId: string,
  businessDate: string,
): Promise<JobRun> {
  if (!(await claimJob(pool, JOB_NAME, businessDate))) {
    return (await findJob(pool, JOB_NAME, businessDate)) as JobRun;
  }
  try {
    await withTransaction(pool, async (conn) => {
      await outbox.enqueue(conn, 'business_day.closed', { venue_id: venueId, business_date: businessDate });
      await finishJob(conn, JOB_NAME, businessDate);
    });
  } catch (error) {
    await failJob(pool, JOB_NAME, businessDate, error instanceof Error ? error.message : String(error));
    throw error;
  }
  return { name: JOB_NAME, run_key: businessDate, status: 'done' };
}
