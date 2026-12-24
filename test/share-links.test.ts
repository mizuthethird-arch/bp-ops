import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import {
  expectMatchesOpenApi,
  startMysql,
  startTestJwks,
  type MysqlHandle,
  type TestDatabase,
  type TestJwks,
} from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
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
const logLines: string[] = [];

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('http://s3.test/x') };
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  const logs = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logLines.push(chunk.toString());
      done();
    },
  });
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  app = buildApp(
    'bp-ops',
    db.pool,
    createLogger('info', logs),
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

async function create(payload: unknown = { kind: 'shopping_list', ref_id: 'list-1' }, perms = ['stock.manage']) {
  const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms })}`;
  return request(app)
    .post('/api/v1/share-links')
    .set('Cookie', cookie)
    .send(payload as object);
}

describe('POST /share-links', () => {
  it('returns the raw token once and stores only its SHA-256 hash', async () => {
    const res = await create();
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'ops', 'postShareLinks');
    const token = String(res.body.token);
    expect(token.length).toBeGreaterThanOrEqual(43);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM share_links WHERE token_hash = ?', [
      sha256(token),
    ]);
    expect(rows[0]).toMatchObject({ kind: 'shopping_list', ref_id: 'list-1' });
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('lasts 24 hours unless ttl_minutes says otherwise', async () => {
    const day = await create();
    const short = await create({ kind: 'shopping_list', ref_id: 'list-1', ttl_minutes: 10 });
    const minutes = (res: { body: { expires_at: string } }) =>
      Math.round((new Date(res.body.expires_at).getTime() - Date.now()) / 60_000);
    expect(minutes(day)).toBe(1440);
    expect(minutes(short)).toBe(10);
  });

  it('gives every link its own token', async () => {
    const [a, b] = [await create(), await create()];
    expect(a.body.token).not.toBe(b.body.token);
  });

  it.each([
    ['no kind', { ref_id: 'x' }],
    ['no ref_id', { kind: 'shopping_list' }],
    ['a ttl of 0', { kind: 'shopping_list', ref_id: 'x', ttl_minutes: 0 }],
    ['a ttl over 7 days', { kind: 'shopping_list', ref_id: 'x', ttl_minutes: 10081 }],
  ])('answers 400 for %s', async (_name, payload) => {
    expect((await create(payload)).status).toBe(400);
  });

  it('answers 403 without stock.manage and 401 without a staff token', async () => {
    expect((await create(undefined, [])).status).toBe(403);
    expect((await request(app).post('/api/v1/share-links').send({ kind: 'a', ref_id: 'b' })).status).toBe(401);
  });
});

describe('GET /share-links/{token}', () => {
  it('shows what the link points to, with no sign-in', async () => {
    const created = await create({ kind: 'shopping_list', ref_id: 'list-7' });
    const res = await request(app).get(`/api/v1/share-links/${String(created.body.token)}`);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getShareLinksByToken');
    expect(res.body).toEqual({ kind: 'shopping_list', ref_id: 'list-7' });
  });

  it('answers 410 link_expired once the link has expired', async () => {
    await db.pool.query('INSERT INTO share_links (token_hash, kind, ref_id, expires_at) VALUES (?, ?, ?, ?)', [
      sha256('old-token'),
      'shopping_list',
      'list-1',
      new Date(Date.now() - 1000),
    ]);
    const res = await request(app).get('/api/v1/share-links/old-token');
    expect(res.status).toBe(410);
    expectMatchesOpenApi(res, 'ops', 'getShareLinksByToken');
    expect(res.body.error.code).toBe('link_expired');
  });

  it('answers 404 for a token that was never created', async () => {
    const res = await request(app).get('/api/v1/share-links/never-created');
    expect(res.status).toBe(404);
    expectMatchesOpenApi(res, 'ops', 'getShareLinksByToken');
  });
});

describe('the raw token stays out of logs and the audit log', () => {
  it('is in no log line and no audit row', async () => {
    const created = await create();
    const token = String(created.body.token);
    await request(app).get(`/api/v1/share-links/${token}`);
    await request(app).get(`/api/v1/share-links/${token}?x=1`);
    expect(logLines.join('')).not.toContain(token);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM audit_log');
    expect(JSON.stringify(rows)).not.toContain(token);
  });
});
