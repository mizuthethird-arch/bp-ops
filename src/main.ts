import {
  createAuth,
  createBroker,
  createLogger,
  createOutbox,
  createPool,
  createRelay,
  createSessionDenylist,
  listenForShutdown,
  loadConfig,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { buildApp } from './app.js';
import { startAuditConsumer } from './consumers/audit.js';
import { createS3ObjectStore } from './infrastructure/s3-object-store.js';

const config = loadConfig({
  JWKS_URL: z.url(),
  VALKEY_URL: z.url(),
  JWT_ISSUER: z.string().min(1),
  S3_ENDPOINT: z.url(),
  S3_PUBLIC_ENDPOINT: z.url(),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  VENUE_ID: z.string().min(1),
});
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: '__Host-bp_s_at',
  denylist: createSessionDenylist(valkey),
});

const store = createS3ObjectStore({
  endpoint: config.S3_ENDPOINT,
  publicEndpoint: config.S3_PUBLIC_ENDPOINT,
  bucket: config.S3_BUCKET,
  accessKey: config.S3_ACCESS_KEY,
  secretKey: config.S3_SECRET_KEY,
});
const consumer = await startAuditConsumer(pool, broker, (error) =>
  logger.error({ err: error }, 'audit consumer failed'),
);
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();
const jobs = {
  outbox: createOutbox({ producer: 'ops', venueId: config.VENUE_ID }),
  venueId: config.VENUE_ID,
  now: () => new Date(),
};
const server = buildApp(config.SERVICE_NAME, pool, logger, broker, auth, store, jobs).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [consumer, relay, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
