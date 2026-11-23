import { createService, pingBroker, pingDb, type Broker, type DbPool, type createAuth } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerAuditLog } from './http/audit-log.js';

/** Builds the Express app of bp-ops: health routes from service-kit, where /readyz checks MySQL and RabbitMQ, and GET /api/v1/audit-log. */
export function buildApp(
  serviceName: string,
  pool: DbPool,
  logger: Logger,
  broker: Broker,
  auth: ReturnType<typeof createAuth>,
): Express {
  return createService({
    serviceName,
    logger,
    ping: () => pingDb(pool),
    pingBroker: () => pingBroker(broker),
    routes: (app) => registerAuditLog(app, pool, auth),
  });
}
