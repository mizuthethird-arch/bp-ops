import { AppError, type createAuth, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import { z } from 'zod';
import { listAuditRows, type AuditEntry } from '../infrastructure/audit-log-store.js';

type Auth = ReturnType<typeof createAuth>;

const date = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const text = z.string().min(1);

const query = z.object({
  actor: text.optional(),
  entity: text.optional(),
  action: text.optional(),
  from: date.optional(),
  to: date.optional(),
  cursor: text.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const invalid = (message: string) => new AppError('validation_error', message);

function encodeCursor(row: AuditEntry): string {
  return Buffer.from(`${row.created_at.toISOString()}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const match = /^(.+)\|(.+)$/.exec(Buffer.from(cursor, 'base64url').toString());
  const createdAt = new Date(String(match?.[1]));
  if (!match || Number.isNaN(createdAt.getTime())) throw invalid('Invalid cursor');
  return { createdAt, id: String(match[2]) };
}

/**
 * GET /api/v1/audit-log for staff with audit.view: the audit rows of the caller's venue, newest first,
 * filtered by actor, entity, action and date, 50 per page (100 at most) with a keyset cursor on (created_at, id).
 */
export function registerAuditLog(app: Express, pool: DbPool, auth: Auth): void {
  app.get('/api/v1/audit-log', auth.requireStaff('audit.view'), async (req, res) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) throw invalid('Invalid filter');
    const { cursor, limit, ...filters } = parsed.data;
    const rows = await listAuditRows(pool, {
      ...filters,
      venueId: (res.locals.staff as { venueId: string }).venueId,
      ...(cursor === undefined ? {} : { after: decodeCursor(cursor) }),
      limit,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      items: page.map((row) => ({ ...row, created_at: row.created_at.toISOString() })),
      next_cursor: rows.length > limit && last ? encodeCursor(last) : null,
    });
  });
}
