import type { createAuth, DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import { listFlags } from '../infrastructure/flags-store.js';

/** GET /api/v1/feature-flags for any signed-in staff: the flags of the caller's venue, cacheable for 60 seconds. */
export function registerFeatureFlags(app: Express, pool: DbPool, auth: ReturnType<typeof createAuth>): void {
  app.get('/api/v1/feature-flags', auth.requireStaff(), async (_req, res) => {
    const items = await listFlags(pool, (res.locals.staff as { venueId: string }).venueId);
    res.set('Cache-Control', 'private, max-age=60').json({ items });
  });
}
