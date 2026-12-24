import { AppError, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import { changeFlag } from '../application/change-flag.js';
import { listFlags } from '../infrastructure/flags-store.js';
import { actorOf } from './actor.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import type { JobsSettings } from './jobs.js';
import { refuseCookies } from './service-only.js';

export interface FeatureFlagsDeps {
  pool: DbPool;
  auth: ReturnType<typeof createAuth>;
  jobs: JobsSettings;
  csrf: CsrfOptions;
  staffCookie: string;
}

const flagChange = z.strictObject({ enabled: z.boolean() });

/**
 * GET /api/v1/feature-flags for any signed-in staff: the flags of the caller's venue, cacheable for 60 seconds.
 * PATCH /api/v1/feature-flags/{key} for staff with settings.manage: turns a flag that exists on or off.
 * GET /internal/feature-flags gives another service (flags.read) the flags of the venue of this installation.
 */
export function registerFeatureFlags(app: Express, { pool, auth, jobs, csrf, staffCookie }: FeatureFlagsDeps): void {
  app.get('/api/v1/feature-flags', auth.requireStaff(), async (_req, res) => {
    const items = await listFlags(pool, (res.locals.staff as { venueId: string }).venueId);
    res.set('Cache-Control', 'private, max-age=60').json({ items });
  });

  app.patch('/api/v1/feature-flags/:key', auth.requireStaff('settings.manage'), requireCsrf(csrf), async (req, res) => {
    const parsed = flagChange.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', 'Send enabled as true or false');
    const change = { key: String(req.params['key']), enabled: parsed.data.enabled };
    const flag = await changeFlag({ pool, ...jobs }, change, actorOf(req, res, staffCookie));
    if (!flag) throw new AppError('not_found', 'Flag not found');
    res.json(flag);
  });

  app.get('/internal/feature-flags', refuseCookies, auth.requireService('flags.read'), async (_req, res) => {
    res.json({ items: await listFlags(pool, jobs.venueId) });
  });
}
