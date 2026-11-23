import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  listenForShutdown,
  loadConfig,
} from '@barpraza/service-kit';
import { z } from 'zod';
import { buildApp } from './app.js';
import { startAuditConsumer } from './consumers/audit.js';

const config = loadConfig({ JWKS_URL: z.url(), JWT_ISSUER: z.string().min(1) });
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const auth = createAuth({ jwksUrl: config.JWKS_URL, issuer: config.JWT_ISSUER });

const consumer = await startAuditConsumer(pool, broker, (error) =>
  logger.error({ err: error }, 'audit consumer failed'),
);
const server = buildApp(config.SERVICE_NAME, pool, logger, broker, auth).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({ server, pool, logger, consumers: [consumer, { stop: () => broker.close() }] });
