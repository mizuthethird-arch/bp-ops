import type { createAuth } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import type { Sync } from '../application/sync.js';
import { actorOf } from './actor.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';

const syncInput = z.strictObject({
  ops: z
    .array(
      z.strictObject({
        id: z.uuid().toLowerCase(),
        kind: z.literal('order_status'),
        order_id: z.string().min(1).max(60),
        to: z.enum(['preparing', 'ready', 'collected']),
        tapped_at: z.iso.datetime(),
      }),
    )
    .min(1)
    .max(50),
});

export interface SyncRouteDeps {
  auth: ReturnType<typeof createAuth>;
  sync: Sync;
  csrf: CsrfOptions;
  staffCookie: string;
}

/** POST /api/v1/sync: the taps a console kept while it had no network. */
export function registerSync(app: Express, { auth, sync, csrf, staffCookie }: SyncRouteDeps): void {
  app.post('/api/v1/sync', auth.requireStaff('console.status'), requireCsrf(csrf), async (req, res) => {
    const input = syncInput.safeParse(req.body);
    if (!input.success) {
      res.status(422).json({ error: { code: 'validation_error', message: 'Send 1 to 50 operations' } });
      return;
    }
    res.json({ results: await sync(input.data.ops, actorOf(req, res, staffCookie)) });
  });
}
