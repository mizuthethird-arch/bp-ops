import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import {
  BAR_PRAZA_VENUE_ID,
  expectMatchesOpenApi,
  startMysql,
  startTestJwks,
  type MysqlHandle,
  type TestDatabase,
  type TestJwks,
} from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { approvalsSettings, noSync } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';
import type { ObjectStore } from '../src/ports/object-store.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('http://s3.test/x') };

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  await db.pool.query('DELETE FROM feature_flags');
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  app = buildApp(
    'bp-ops',
    db.pool,
    createLogger('silent'),
    broker,
    auth,
    store,
    jobsSettings,
    approvalsSettings(),
    noSync,
  );
});
afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});

const get = (cookie?: string) => {
  const req = request(app).get('/api/v1/feature-flags');
  return cookie === undefined ? req : req.set('Cookie', cookie);
};

describe('GET /feature-flags', () => {
  it('returns an empty list for a venue without flags', async () => {
    const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'floor', perms: [] })}`;
    const res = await get(cookie);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getFeatureFlags');
    expect(res.body).toEqual({ items: [] });
  });

  it('returns key and enabled of the venue to any signed-in staff, and never the flags of another venue', async () => {
    await db.pool.query(
      'INSERT INTO feature_flags (venue_id, `key`, enabled, updated_by, updated_at) VALUES (?, ?, ?, ?, NOW(3)), (?, ?, ?, ?, NOW(3)), (?, ?, ?, ?, NOW(3))',
      [
        BAR_PRAZA_VENUE_ID,
        'kds',
        1,
        'staff-1',
        BAR_PRAZA_VENUE_ID,
        'booking',
        0,
        'staff-1',
        'other-venue',
        'secret',
        1,
        'staff-9',
      ],
    );
    const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'floor', perms: [] })}`;
    const res = await get(cookie);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getFeatureFlags');
    expect(res.body.items).toEqual([
      { key: 'booking', enabled: false },
      { key: 'kds', enabled: true },
    ]);
  });

  it('lets the browser cache the answer for 60 seconds', async () => {
    const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'floor', perms: [] })}`;
    const res = await get(cookie);
    expect(res.headers['cache-control']).toBe('private, max-age=60');
  });

  it('answers 401 to a customer token and to no token', async () => {
    const customer = `bp_staff=${await jwks.signCustomerToken()}`;
    expect((await get(customer)).status).toBe(401);
    expect((await get()).status).toBe(401);
  });
});

describe('GET /internal/feature-flags', () => {
  const read = async (scope: string, cookie?: string) => {
    const token = await jwks.signServiceToken({ sub: 'intel', scope });
    const call = request(app).get('/internal/feature-flags').set('Authorization', `Bearer ${token}`);
    return cookie === undefined ? call : call.set('Cookie', cookie);
  };

  it('gives another service the flags of the venue', async () => {
    const res = await read('flags.read');
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getInternalFeatureFlags');
    expect(res.body.items).toContainEqual({ key: 'kds', enabled: true });
  });

  it('refuses another scope and a browser', async () => {
    expect((await read('jobs.run')).status).toBe(403);
    expect((await read('flags.read', 'a=1')).status).toBe(403);
  });
});
