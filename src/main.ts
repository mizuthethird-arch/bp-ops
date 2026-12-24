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
import { createApprovals } from './application/approvals.js';
import { forgetOldAudit } from './application/retention.js';
import { createSync } from './application/sync.js';
import { startAuditConsumer } from './consumers/audit.js';
import { createApprovalServices } from './infrastructure/approval-services.js';
import { startDailyJob } from './infrastructure/daily-job.js';
import { createOrderMoves } from './infrastructure/order-moves.js';
import { createS3ObjectStore } from './infrastructure/s3-object-store.js';

const STAFF_COOKIE = '__Host-bp_s_at';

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
  IDENTITY_URL: z.url(),
  ORDERING_URL: z.url(),
  PAYMENTS_URL: z.url(),
  SERVICE_CLIENT_SECRET: z.string().min(1),
  RETENTION: z.enum(['on', 'off']).default('off'),
  CSRF_ALLOWED_ORIGINS: z
    .string()
    .min(1)
    .transform((value) => value.split(',').map((origin) => origin.trim())),
});
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: STAFF_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'ops',
  clientSecret: config.SERVICE_CLIENT_SECRET,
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
const outbox = createOutbox({ producer: 'ops', venueId: config.VENUE_ID });
const jobs = {
  outbox,
  venueId: config.VENUE_ID,
  now: () => new Date(),
};
const approvals = {
  approvals: createApprovals({
    pool,
    outbox,
    now: jobs.now,
    services: createApprovalServices({
      identityUrl: config.IDENTITY_URL,
      orderingUrl: config.ORDERING_URL,
      paymentsUrl: config.PAYMENTS_URL,
      getServiceToken: auth.getServiceToken,
    }),
  }),
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: '__Host-bp_csrf' },
  staffCookie: STAFF_COOKIE,
};
const sync = createSync({
  pool,
  now: jobs.now,
  moveOrder: createOrderMoves({ orderingUrl: config.ORDERING_URL, getServiceToken: auth.getServiceToken }),
});
const server = buildApp(config.SERVICE_NAME, pool, logger, broker, auth, store, jobs, approvals, sync).listen(
  config.PORT,
  () => {
    logger.info({ port: config.PORT }, 'listening');
  },
);
const retention = startDailyJob({
  name: 'retention',
  isOn: config.RETENTION === 'on',
  logger,
  run: () => forgetOldAudit(pool),
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [retention, consumer, relay, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
