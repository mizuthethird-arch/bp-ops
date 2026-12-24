import { AppError, type createAuth, type DbPool, type Outbox } from '@barpraza/service-kit';
import type { Express, Response } from 'express';
import { z } from 'zod';
import { closeBusinessDay } from '../application/close-business-day.js';
import { closeDayByHand } from '../application/close-day-by-hand.js';
import { listSchedule, REPORTED_JOBS } from '../application/schedule.js';
import { previousBusinessDate } from '../domain/business-date.js';
import { saveFinishedRun, type JobRun } from '../infrastructure/jobs-store.js';
import { actorOf } from './actor.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { refuseCookies } from './service-only.js';

export interface JobsSettings {
  outbox: Pick<Outbox, 'enqueue'>;
  venueId: string;
  now: () => Date;
}

export interface JobsDeps {
  pool: DbPool;
  auth: ReturnType<typeof createAuth>;
  jobs: JobsSettings;
  csrf: CsrfOptions;
  staffCookie: string;
}

const closeRequest = z.object({ business_date: z.iso.date().optional() });
const runReport = z
  .strictObject({
    name: z.enum(REPORTED_JOBS),
    status: z.enum(['done', 'failed']),
    started_at: z.iso.datetime().transform((value) => new Date(value)),
    finished_at: z.iso.datetime().transform((value) => new Date(value)),
  })
  .refine((run) => run.finished_at >= run.started_at);

function sendRun(res: Response, run: JobRun): void {
  if (run.status === 'done') res.json(run);
  else res.status(409).json({ error: { code: 'job_running', message: `${run.name} ${run.run_key} is ${run.status}` } });
}

/**
 * GET /api/v1/jobs and POST /api/v1/jobs/close-business-day for staff with settings.manage.
 * POST /internal/jobs/close-business-day and POST /internal/job-runs for a service with the jobs.run scope.
 */
export function registerJobs(app: Express, { pool, auth, jobs, csrf, staffCookie }: JobsDeps): void {
  app.get('/api/v1/jobs', auth.requireStaff('settings.manage'), async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ items: await listSchedule(pool) });
  });

  app.post(
    '/api/v1/jobs/close-business-day',
    auth.requireStaff('settings.manage'),
    requireCsrf(csrf),
    async (req, res) => {
      sendRun(res, await closeDayByHand(pool, jobs, actorOf(req, res, staffCookie)));
    },
  );

  app.post('/internal/jobs/close-business-day', refuseCookies, auth.requireService('jobs.run'), async (req, res) => {
    const parsed = closeRequest.safeParse(req.body ?? {});
    if (!parsed.success) throw new AppError('validation_error', 'Invalid business date');
    const businessDate = parsed.data.business_date ?? previousBusinessDate(jobs.now());
    sendRun(res, await closeBusinessDay(pool, jobs.outbox, jobs.venueId, businessDate));
  });

  app.post('/internal/job-runs', refuseCookies, auth.requireService('jobs.run'), async (req, res) => {
    const parsed = runReport.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', 'Invalid job run');
    await saveFinishedRun(pool, parsed.data);
    res.status(204).end();
  });
}
