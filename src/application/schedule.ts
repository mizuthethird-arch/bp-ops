import type { DbPool } from '@barpraza/service-kit';
import { listLastRuns, type JobStatus } from '../infrastructure/jobs-store.js';
import { JOB_NAME } from './close-business-day.js';

/** The jobs of other services, which the scheduler reports to ops. */
export const REPORTED_JOBS = ['forecast', 'weather-sync', 'cost-refresh', 'cleanup-unconfirmed-photos'] as const;

/** The times of scheduler/crontab in bp-platform, in Europe/Madrid. */
const TIMES: Record<typeof JOB_NAME | (typeof REPORTED_JOBS)[number], string> = {
  'close-business-day': '06:00',
  forecast: '04:15',
  'weather-sync': '04:00',
  'cost-refresh': '05:00',
  'cleanup-unconfirmed-photos': '03:00',
};

export interface ScheduledJob {
  name: string;
  runs_at: string;
  status: JobStatus | null;
  last_run_at: Date | null;
}

/** Every job of the schedule with how its last run went. */
export async function listSchedule(pool: DbPool): Promise<ScheduledJob[]> {
  const lastRuns = await listLastRuns(pool);
  return ([JOB_NAME, ...REPORTED_JOBS] as const).map((name) => {
    const last = lastRuns.find((run) => run.name === name);
    return { name, runs_at: TIMES[name], status: last?.status ?? null, last_run_at: last?.last_run_at ?? null };
  });
}
