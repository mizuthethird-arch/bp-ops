import { createHash, randomBytes } from 'node:crypto';
import { AppError, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import { findShareLink, insertShareLink } from '../infrastructure/share-links-store.js';

const shareLinkRequest = z.object({
  kind: z.string().min(1),
  ref_id: z.string().min(1),
  ttl_minutes: z.number().int().min(1).max(10080).default(1440),
});

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * POST /api/v1/share-links for staff with stock.manage: makes a link and returns its token once, stored only as a SHA-256 hash.
 * GET /api/v1/share-links/{token}, public: what the link points to, 404 for an unknown token, 410 link_expired after expires_at.
 */
export function registerShareLinks(app: Express, pool: DbPool, auth: ReturnType<typeof createAuth>): void {
  app.post('/api/v1/share-links', auth.requireStaff('stock.manage'), async (req, res) => {
    const parsed = shareLinkRequest.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', 'Invalid share link');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + parsed.data.ttl_minutes * 60_000);
    await insertShareLink(pool, hashOf(token), parsed.data.kind, parsed.data.ref_id, expiresAt);
    res.status(201).json({ token, expires_at: expiresAt.toISOString() });
  });

  app.get('/api/v1/share-links/:token', async (req, res) => {
    const found = await findShareLink(pool, hashOf(String(req.params['token'])));
    if (!found) throw new AppError('not_found', 'Link not found');
    if (found.expires_at.getTime() <= Date.now()) throw new AppError('link_expired', 'This link has expired');
    res.json({ kind: found.kind, ref_id: found.ref_id });
  });
}
