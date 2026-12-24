import type { Request, Response } from 'express';
import type { Actor } from '../application/approvals.js';
import { readCookie } from './csrf.js';

/** The staff member and the name in the token that requireStaff already verified. */
export function actorOf(req: Request, res: Response, staffCookie: string): Actor {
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
