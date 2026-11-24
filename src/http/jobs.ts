import { AppError, type createAuth, type DbPool, type Outbox } from '@barpraza/service-kit';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { closeBusinessDay } from '../application/close-business-day.js';
import { previousBusinessDate } from '../domain/business-date.js';

export interface JobsSettings {
  outbox: Pick<Outbox, 'enqueue'>;
  venueId: string;
  now: () => Date;
}

const closeRequest = z.object({ business_date: z.iso.date().optional() });

/** /internal/* is for services on the compose network only: a request that carries a browser cookie is refused. */
function refuseCookies(req: Request, _res: Response, next: NextFunction): void {
  if (req.headers.cookie) throw new AppError('forbidden', 'Forbidden');
  next();
}

/** POST /internal/jobs/close-business-day for a service with the jobs.run scope. Not routed by the gateway. */
export function registerJobs(
  app: Express,
  pool: DbPool,
  auth: ReturnType<typeof createAuth>,
  jobs: JobsSettings,
): void {
  app.post('/internal/jobs/close-business-day', refuseCookies, auth.requireService('jobs.run'), async (req, res) => {
    const parsed = closeRequest.safeParse(req.body ?? {});
    if (!parsed.success) throw new AppError('validation_error', 'Invalid business date');
    const businessDate = parsed.data.business_date ?? previousBusinessDate(jobs.now());
    const run = await closeBusinessDay(pool, jobs.outbox, jobs.venueId, businessDate);
    if (run.status !== 'done') {
      res.status(409).json({ error: { code: 'job_running', message: `${run.name} ${run.run_key} is ${run.status}` } });
      return;
    }
    res.json(run);
  });
}
