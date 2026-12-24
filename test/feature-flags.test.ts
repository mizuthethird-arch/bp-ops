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
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { approvalsSettings, CSRF_COOKIE, noSync, ORIGIN } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';
import type { ObjectStore } from '../src/ports/object-store.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;
let appWithoutOutbox: ReturnType<typeof buildApp>;

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('http://s3.test/x') };

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  await db.pool.query('DELETE FROM feature_flags');
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const build = (jobs = jobsSettings) =>
    buildApp('bp-ops', db.pool, createLogger('silent'), broker, auth, store, jobs, approvalsSettings(), noSync);
  app = build();
  appWithoutOutbox = build({ ...jobsSettings, outbox: { enqueue: () => Promise.reject(new Error('no outbox')) } });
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

describe('PATCH /feature-flags/:key', () => {
  const OLD = '2026-01-01 00:00:00.000';

  beforeEach(async () => {
    await db.pool.query('DELETE FROM outbox');
    await db.pool.query('DELETE FROM feature_flags');
    await db.pool.query('INSERT INTO feature_flags (venue_id, `key`, enabled, updated_by, updated_at) VALUES ?', [
      [
        [BAR_PRAZA_VENUE_ID, 'channels.sms', 0, 'staff-old', OLD],
        [BAR_PRAZA_VENUE_ID, 'intel.forecast', 1, 'staff-old', OLD],
        ['other-venue', 'channels.sms', 0, 'staff-old', OLD],
        ['other-venue', 'secret', 0, 'staff-old', OLD],
      ],
    ]);
  });

  const signIn = (perms = ['settings.manage']) => jwks.signStaffToken({ role: 'owner', perms, sub: 'staff-owner' });
  const patch = async (key: string, body?: object, token?: string, target = app) =>
    request(target)
      .patch(`/api/v1/feature-flags/${key}`)
      .set('Cookie', `bp_staff=${token ?? (await signIn())}; ${CSRF_COOKIE}=token`)
      .set({ Origin: ORIGIN, 'X-CSRF-Token': 'token' })
      .send(body);

  async function flags(): Promise<RowDataPacket[]> {
    const [rows] = await db.pool.query<RowDataPacket[]>(
      'SELECT venue_id, `key`, enabled, updated_by, updated_at = ? AS untouched FROM feature_flags ORDER BY venue_id, `key`',
      [OLD],
    );
    return rows;
  }
  async function audits(): Promise<Record<string, unknown>[]> {
    const [rows] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'audit.entry'");
    return rows.map((row) => row['payload'].data);
  }
  async function expectNothingWritten(before: RowDataPacket[]) {
    expect(await flags()).toEqual(before);
    expect(await audits()).toEqual([]);
  }

  it.each([
    ['channels.sms', true],
    ['intel.forecast', false],
  ])('sets %s to %s, saves who did it and audits it once', async (key, enabled) => {
    const before = await flags();
    const res = await patch(key, { enabled });
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'patchFeatureFlagsByKey');
    expect(res.body).toEqual({ key, enabled });
    expect(await flags()).toEqual(
      before.map((row) =>
        row['venue_id'] === BAR_PRAZA_VENUE_ID && row['key'] === key
          ? { ...row, enabled: Number(enabled), updated_by: 'staff-owner', untouched: 0 }
          : row,
      ),
    );
    expect(await audits()).toEqual([
      expect.objectContaining({
        actor_id: 'staff-owner',
        action: 'feature_flag.changed',
        entity: 'feature_flag',
        entity_id: key,
        data: { enabled: String(enabled) },
      }),
    ]);
  });

  it('shows the new value in both lists', async () => {
    await patch('channels.sms', { enabled: true });
    const service = await jwks.signServiceToken({ sub: 'intel', scope: 'flags.read' });
    const internal = await request(app).get('/internal/feature-flags').set('Authorization', `Bearer ${service}`);
    const staff = await get(`bp_staff=${await signIn([])}`);
    for (const res of [staff, internal]) {
      expect(res.body.items).toEqual([
        { key: 'channels.sms', enabled: true },
        { key: 'intel.forecast', enabled: true },
      ]);
    }
  });

  it('answers 200 and writes nothing when the flag already has that value', async () => {
    const before = await flags();
    const res = await patch('intel.forecast', { enabled: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ key: 'intel.forecast', enabled: true });
    await expectNothingWritten(before);
  });

  it.each([['unknown'], ['secret']])('answers 404 for %s, which this venue does not have', async (key) => {
    const before = await flags();
    const res = await patch(key, { enabled: true });
    expect(res.status).toBe(404);
    expectMatchesOpenApi(res, 'ops', 'patchFeatureFlagsByKey');
    expect(res.body.error.code).toBe('not_found');
    await expectNothingWritten(before);
  });

  it.each([[undefined], [{}], [{ enabled: 'true' }], [{ enabled: true, venue_id: 'other-venue' }]])(
    'refuses the body %j with 400',
    async (body) => {
      const before = await flags();
      const res = await patch('channels.sms', body);
      expect(res.status).toBe(400);
      expectMatchesOpenApi(res, 'ops', 'patchFeatureFlagsByKey');
      expect(res.body.error.code).toBe('validation_error');
      await expectNothingWritten(before);
    },
  );

  it('needs settings.manage', async () => {
    const before = await flags();
    expect((await patch('channels.sms', { enabled: true }, await signIn(['audit.view']))).status).toBe(403);
    await expectNothingWritten(before);
  });

  it('answers 401 to a customer token and to no token', async () => {
    const before = await flags();
    expect((await patch('channels.sms', { enabled: true }, await jwks.signCustomerToken())).status).toBe(401);
    expect((await request(app).patch('/api/v1/feature-flags/channels.sms').send({ enabled: true })).status).toBe(401);
    await expectNothingWritten(before);
  });

  it.each([
    ['no CSRF header', { Origin: ORIGIN }],
    ['another CSRF token', { Origin: ORIGIN, 'X-CSRF-Token': 'other' }],
    ['another origin', { Origin: 'https://evil.test', 'X-CSRF-Token': 'token' }],
  ])('refuses %s', async (_name, headers) => {
    const before = await flags();
    const res = await request(app)
      .patch('/api/v1/feature-flags/channels.sms')
      .set('Cookie', `bp_staff=${await signIn()}; ${CSRF_COOKIE}=token`)
      .set(headers)
      .send({ enabled: true });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
    await expectNothingWritten(before);
  });

  it('keeps the old value when the audit entry cannot be written', async () => {
    const before = await flags();
    expect((await patch('channels.sms', { enabled: true }, undefined, appWithoutOutbox)).status).toBe(500);
    await expectNothingWritten(before);
  });
});
