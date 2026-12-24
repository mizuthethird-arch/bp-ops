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
import { approvalsSettings, noSync } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';
import type { ObjectStore } from '../src/ports/object-store.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;
let puts: { key: string; body: string; contentType: string }[];
let signed: { key: string; seconds: number }[];
let failPut = false;

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
const store: ObjectStore = {
  put: (key, body, contentType) => {
    if (failPut) return Promise.reject(new Error('s3 down'));
    puts.push({ key, body, contentType });
    return Promise.resolve();
  },
  signedGetUrl: (key, seconds) => {
    signed.push({ key, seconds });
    return Promise.resolve(`http://s3.test/bp-exports/${key}?X-Amz-Expires=${String(seconds)}`);
  },
};

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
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
beforeEach(() => {
  puts = [];
  signed = [];
  failPut = false;
});

const body = {
  venue_id: BAR_PRAZA_VENUE_ID,
  kind: 'orders',
  requested_by: 'staff-1',
  rows: [
    ['id', 'total'],
    ['1', '12.50'],
  ],
};

async function post(payload: unknown = body, scope = 'exports.write') {
  const token = await jwks.signServiceToken({ sub: 'reports', scope });
  return request(app)
    .post('/api/v1/ops/exports')
    .set('Authorization', `Bearer ${token}`)
    .send(payload as object);
}

async function get(id: string, perms = ['reports.view']) {
  const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms })}`;
  return request(app).get(`/api/v1/ops/exports/${id}`).set('Cookie', cookie);
}

describe('POST /ops/exports', () => {
  it('writes the CSV to the bucket, saves the row and returns a 15 minute signed URL', async () => {
    const res = await post();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'ops', 'postOpsExports');
    expect(res.body).toMatchObject({ kind: 'orders', status: 'ready' });
    expect(puts).toEqual([
      {
        key: `${BAR_PRAZA_VENUE_ID}/orders/${String(res.body.id)}.csv`,
        body: 'id,total\r\n1,12.50\r\n',
        contentType: 'text/csv; charset=utf-8',
      },
    ]);
    expect(signed[0]?.seconds).toBe(900);
    expect(res.body.url).toContain('X-Amz-Expires=900');
    const expiresIn = new Date(res.body.expires_at).getTime() - Date.now();
    expect(expiresIn).toBeGreaterThan(14 * 60_000);
    expect(expiresIn).toBeLessThanOrEqual(15 * 60_000);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM exports WHERE id = ?', [res.body.id]);
    expect(rows[0]).toMatchObject({ venue_id: BAR_PRAZA_VENUE_ID, status: 'ready', requested_by: 'staff-1' });
  });

  it('marks the export failed and answers 500 when the bucket fails', async () => {
    failPut = true;
    const res = await post();
    expect(res.status).toBe(500);
    const [rows] = await db.pool.query<RowDataPacket[]>("SELECT status FROM exports WHERE status = 'failed'");
    expect(rows).toHaveLength(1);
  });

  it.each([
    ['an unknown kind', { ...body, kind: 'secrets' }],
    ['no rows', { ...body, rows: undefined }],
    ['a cell that is not text', { ...body, rows: [[1]] }],
  ])('answers 400 for %s', async (_name, payload) => {
    expect((await post(payload)).status).toBe(400);
    expect(puts).toEqual([]);
  });

  it('answers 403 to a service token without the scope and 401 to a staff cookie', async () => {
    expect((await post(body, 'other.scope')).status).toBe(403);
    const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms: ['reports.view'] })}`;
    expect((await request(app).post('/api/v1/ops/exports').set('Cookie', cookie).send(body)).status).toBe(401);
  });
});

describe('GET /ops/exports/{id}', () => {
  it('gives the status and a new signed URL to staff with reports.view', async () => {
    const created = await post();
    signed = [];
    const res = await get(created.body.id);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getOpsExportsById');
    expect(res.body).toMatchObject({ id: created.body.id, status: 'ready' });
    expect(signed[0]?.seconds).toBe(900);
  });

  it('gives no URL for a failed export', async () => {
    failPut = true;
    await post();
    const [rows] = await db.pool.query<RowDataPacket[]>("SELECT id FROM exports WHERE status = 'failed' LIMIT 1");
    const res = await get(String(rows[0]?.['id']));
    expect(res.body).toMatchObject({ status: 'failed', url: null, expires_at: null });
  });

  it('answers 404 for an unknown id and for an export of another venue', async () => {
    await db.pool.query(
      "INSERT INTO exports (id, venue_id, kind, status, s3_key, requested_by, expires_at) VALUES ('00000000-0000-4000-8000-000000000009', 'other-venue', 'orders', 'ready', 'k', 'x', NULL)",
    );
    expect((await get('00000000-0000-4000-8000-000000000001')).status).toBe(404);
    expect((await get('00000000-0000-4000-8000-000000000009')).status).toBe(404);
  });

  it('answers 403 without reports.view', async () => {
    expect((await get('x', [])).status).toBe(403);
  });
});
