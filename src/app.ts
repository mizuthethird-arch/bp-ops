import { createService, pingBroker, pingDb, type Broker, type DbPool, type createAuth } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerAuditLog } from './http/audit-log.js';
import { registerExports } from './http/exports.js';
import { registerFeatureFlags } from './http/feature-flags.js';
import { registerShareLinks } from './http/share-links.js';
import type { ObjectStore } from './ports/object-store.js';

/** Builds the Express app of bp-ops: health routes from service-kit, where /readyz checks MySQL and RabbitMQ, and the audit log, feature flags, exports and share-link routes. */
export function buildApp(
  serviceName: string,
  pool: DbPool,
  logger: Logger,
  broker: Broker,
  auth: ReturnType<typeof createAuth>,
  store: ObjectStore,
): Express {
  return createService({
    serviceName,
    logger,
    ping: () => pingDb(pool),
    pingBroker: () => pingBroker(broker),
    routes: (app) => {
      registerAuditLog(app, pool, auth);
      registerFeatureFlags(app, pool, auth);
      registerExports(app, pool, auth, store);
      registerShareLinks(app, pool, auth);
    },
  });
}
