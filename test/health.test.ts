import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import { expectMatchesOpenApi, startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { ObjectStore } from '../src/ports/object-store.js';
import { approvalsSettings, noSync } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

const broker = (up: boolean): Broker =>
  ({
    channel: () => (up ? Promise.resolve({ close: () => Promise.resolve() }) : Promise.reject(new Error('down'))),
  }) as unknown as Broker;

const auth = createAuth({ jwksUrl: 'http://127.0.0.1:1/jwks', issuer: 'https://identity.test' });
const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('') };
const app = (up: boolean) =>
  buildApp(
    'bp-ops',
    db.pool,
    createLogger('silent'),
    broker(up),
    auth,
    store,
    jobsSettings,
    approvalsSettings(),
    noSync,
  );

describe('health contract of bp-ops', () => {
  it.each([
    ['/healthz', 'getHealthz'],
    ['/api/health-check', 'getApiHealthCheck'],
  ])('answers GET %s with status ok as the contract says', async (path, operationId) => {
    const res = await request(app(true)).get(path);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expectMatchesOpenApi(res, 'ops', operationId);
  });

  it('answers GET /readyz 200 when MySQL and RabbitMQ answer', async () => {
    const res = await request(app(true)).get('/readyz');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getReadyz');
  });

  it('answers GET /readyz 503 unavailable when RabbitMQ does not answer', async () => {
    const res = await request(app(false)).get('/readyz');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable' });
    expectMatchesOpenApi(res, 'ops', 'getReadyz');
  });

  it('keeps /healthz at 200 when RabbitMQ is down, so the container is not killed', async () => {
    expect((await request(app(false)).get('/healthz')).status).toBe(200);
  });
});
