import { AppError, type createAuth } from '@barpraza/service-kit';
import type { ErrorRequestHandler, Express, Request, Response } from 'express';
import { z } from 'zod';
import { Refusal, type Actor, type Approvals } from '../application/approvals.js';
import { ServiceUnavailable } from '../ports/approval-services.js';
import { readCookie, requireCsrf, type CsrfOptions } from './csrf.js';

const MAX_CENTS = 1_000_000;
const reason = z.enum(['regular_customer', 'long_wait', 'bar_error', 'staff']);
const line = z.strictObject({ line_id: z.guid(), qty: z.number().int().min(1).max(100) });
const comp = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('lines'), lines: z.array(line).min(1).max(100), reason }),
  z.strictObject({ kind: z.literal('percent'), percent: z.number().int().min(1).max(100), reason }),
  z.strictObject({ kind: z.literal('amount'), amount_cents: z.number().int().min(1).max(MAX_CENTS), reason }),
]);
const approvalInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('cancel'),
    order_id: z.guid().toLowerCase(),
    reason: z.string().trim().min(1).max(200),
  }),
  z.strictObject({ action: z.literal('comp'), order_id: z.guid().toLowerCase(), comp }),
]);
const decisionInput = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('approve'),
    approver_id: z.string().min(1).max(36),
    pin: z.string().regex(/^\d{4,8}$/),
  }),
  z.strictObject({ decision: z.literal('reject') }),
]);

export interface ApprovalsRoutesDeps {
  auth: ReturnType<typeof createAuth>;
  approvals: Approvals;
  csrf: CsrfOptions;
  staffCookie: string;
}

/** Sends the refusals of an approval, and 503 when another service cannot be asked. */
const approvalErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof Refusal) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, ...error.details } });
  } else if (error instanceof ServiceUnavailable) {
    res.status(503).json({ error: { code: 'service_unavailable', message: 'Try again in a moment' } });
  } else {
    next(error);
  }
};

/** The /approvals routes: the floor asks, and a person with the permission approves with their PIN on the same device. */
export function registerApprovals(app: Express, { auth, approvals, csrf, staffCookie }: ApprovalsRoutesDeps): void {
  const canAsk = auth.requireStaff('orders.take');

  /** The staff member and the name in the token that requireStaff already verified. */
  function actorOf(req: Request, res: Response): Actor {
    const staff = res.locals.staff as { userId: string; venueId: string };
    const payload = String(readCookie(req, staffCookie).split('.')[1]);
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    return {
      id: staff.userId,
      name: typeof claims['name'] === 'string' ? claims['name'].slice(0, 120) : '',
      venueId: staff.venueId,
      requestId: String(res.locals.requestId),
    };
  }

  app.get('/api/v1/approvals', auth.requireStaff('audit.view'), async (_req, res) => {
    res.json({ items: await approvals.list((res.locals.staff as { venueId: string }).venueId) });
  });

  app.post('/api/v1/approvals', canAsk, requireCsrf(csrf), async (req, res) => {
    const parsed = approvalInput.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', 'Choose cancel with a reason, or a comp');
    res.status(201).json(await approvals.request(parsed.data, actorOf(req, res)));
  });

  app.post('/api/v1/approvals/:id/decide', canAsk, requireCsrf(csrf), async (req, res) => {
    const parsed = decisionInput.safeParse(req.body);
    if (!parsed.success) throw new AppError('validation_error', 'Approve with a person and their PIN, or reject');
    res.json(await approvals.decide(String(req.params['id']), parsed.data, actorOf(req, res)));
  });

  app.use('/api/v1/approvals', approvalErrors);
}
