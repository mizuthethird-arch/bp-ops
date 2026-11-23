import { createService, pingBroker, pingDb, type Broker, type DbPool } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';

/** Builds the Express app of bp-ops: health routes from service-kit, where /readyz checks MySQL and RabbitMQ. */
export function buildApp(serviceName: string, pool: DbPool, logger: Logger, broker: Broker): Express {
  return createService({
    serviceName,
    logger,
    ping: () => pingDb(pool),
    pingBroker: () => pingBroker(broker),
  });
}
