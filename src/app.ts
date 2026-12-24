import { createService, pingBroker, pingDb, type Broker, type DbPool, type createAuth } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerApprovals, type ApprovalsRoutesDeps } from './http/approvals.js';
import { registerAuditLog } from './http/audit-log.js';
import { registerExports } from './http/exports.js';
import { registerFeatureFlags } from './http/feature-flags.js';
import { registerJobs, type JobsSettings } from './http/jobs.js';
import { registerShareLinks } from './http/share-links.js';
import { registerSync, type SyncRouteDeps } from './http/sync.js';
import type { ObjectStore } from './ports/object-store.js';

/** Builds the Express app of bp-ops: health routes from service-kit, where /readyz checks MySQL and RabbitMQ, and the audit log, feature flags, exports, share-link, job, approval and sync routes. */
export function buildApp(
  serviceName: string,
  pool: DbPool,
  logger: Logger,
  broker: Broker,
  auth: ReturnType<typeof createAuth>,
  store: ObjectStore,
  jobs: JobsSettings,
  approvals: Omit<ApprovalsRoutesDeps, 'auth'>,
  sync: SyncRouteDeps['sync'],
): Express {
  return createService({
    serviceName,
    logger,
    ping: () => pingDb(pool),
    pingBroker: () => pingBroker(broker),
    routes: (app) => {
      registerAuditLog(app, pool, auth);
      registerFeatureFlags(app, { pool, auth, jobs, csrf: approvals.csrf, staffCookie: approvals.staffCookie });
      registerExports(app, pool, auth, store);
      registerShareLinks(app, pool, auth);
      registerJobs(app, { pool, auth, jobs, csrf: approvals.csrf, staffCookie: approvals.staffCookie });
      registerApprovals(app, { auth, ...approvals });
      registerSync(app, { auth, sync, csrf: approvals.csrf, staffCookie: approvals.staffCookie });
    },
  });
}
