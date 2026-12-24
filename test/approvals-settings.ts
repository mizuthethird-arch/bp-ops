import { createApprovals } from '../src/application/approvals.js';
import type { ApprovalsRoutesDeps } from '../src/http/approvals.js';
import type { Sync } from '../src/application/sync.js';
import type { ApprovalServices } from '../src/ports/approval-services.js';
import type { DbPool } from '@barpraza/service-kit';
import { jobsSettings } from './jobs-settings.js';

export const ORIGIN = 'https://bp.localhost';
export const CSRF_COOKIE = '__Host-bp_csrf';

const unused = () => Promise.reject(new Error('not used here'));

/** The approval settings of buildApp. Tests of other routes can leave the services out. */
export function approvalsSettings(
  pool: DbPool = {} as never,
  services: ApprovalServices = { listPeopleWith: unused, checkPin: unused, findOrder: unused, run: unused },
  now: () => Date = () => new Date(),
): Omit<ApprovalsRoutesDeps, 'auth'> {
  return {
    approvals: createApprovals({ pool, outbox: jobsSettings.outbox as never, services, now }),
    csrf: { allowedOrigins: [ORIGIN], cookieName: CSRF_COOKIE },
    staffCookie: 'bp_staff',
  };
}

/** For the tests of the other routes. */
export const noSync: Sync = unused;
