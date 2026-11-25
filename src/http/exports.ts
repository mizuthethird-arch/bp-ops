import { AppError, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import { runExport, URL_SECONDS } from '../application/export-worker.js';
import { findExport } from '../infrastructure/exports-store.js';
import type { ObjectStore } from '../ports/object-store.js';

const exportRequest = z.object({
  venue_id: z.string().min(1),
  kind: z.enum(['orders', 'reports', 'stock']),
  requested_by: z.string().min(1),
  rows: z.array(z.array(z.string())),
});

/**
 * POST /api/v1/ops/exports for a service with the exports.write scope: stores the CSV it built and answers with a signed URL.
 * GET /api/v1/ops/exports/{id} for staff with reports.view: the export of their venue with a new signed URL.
 */
export function registerExports(
  app: Express,
  pool: DbPool,
  auth: ReturnType<typeof createAuth>,
  store: ObjectStore,
): void {
  app.post('/api/v1/ops/exports', auth.requireService('exports.write'), async (req, res) => {
    const parsed = exportRequest.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', 'Invalid export');
    res.status(201).json(await runExport(pool, store, parsed.data));
  });

  app.get('/api/v1/ops/exports/:id', auth.requireStaff('reports.view'), async (req, res) => {
    const found = await findExport(pool, (res.locals.staff as { venueId: string }).venueId, String(req.params['id']));
    if (!found) throw new AppError('not_found', 'Export not found');
    const ready = found.status === 'ready';
    res.json({
      id: found.id,
      kind: found.kind,
      status: found.status,
      url: ready ? await store.signedGetUrl(found.s3_key, URL_SECONDS) : null,
      expires_at: ready ? new Date(Date.now() + URL_SECONDS * 1000).toISOString() : null,
    });
  });
}
