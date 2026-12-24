import { createAuth, createLogger, createOutbox, type Broker } from '@barpraza/service-kit';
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
import { closeBusinessDay } from '../src/application/close-business-day.js';
import type { ObjectStore } from '../src/ports/object-store.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('http://s3.test/x') };
const outbox = createOutbox({ producer: 'ops', venueId: BAR_PRAZA_VENUE_ID });
const route = '/internal/jobs/close-business-day';

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const jobs = { outbox, venueId: BAR_PRAZA_VENUE_ID, now: () => new Date('2026-11-20T05:00:00Z') };
  app = buildApp('bp-ops', db.pool, createLogger('silent'), broker, auth, store, jobs, approvalsSettings(), noSync);
});
afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  await db.pool.query('DELETE FROM jobs');
  await db.pool.query('DELETE FROM outbox');
});

async function post(body?: object, scope = 'jobs.run') {
  const token = await jwks.signServiceToken({ sub: 'scheduler', scope });
  const call = request(app).post(route).set('Authorization', `Bearer ${token}`);
  return body ? call.send(body) : call;
}

async function rows(sql: string): Promise<RowDataPacket[]> {
  const [result] = await db.pool.query<RowDataPacket[]>(sql);
  return result;
}

describe('POST /internal/jobs/close-business-day', () => {
  it('run twice for 2026-11-19 leaves one done row and one business_day.closed message', async () => {
    const first = await post({ business_date: '2026-11-19' });
    const second = await post({ business_date: '2026-11-19' });

    expect(first.status).toBe(200);
    expectMatchesOpenApi(first, 'ops', 'postInternalJobsCloseBusinessDay');
    expect(second.body).toEqual({ name: 'close-business-day', run_key: '2026-11-19', status: 'done' });
    expect(await rows("SELECT status FROM jobs WHERE run_key = '2026-11-19'")).toEqual([{ status: 'done' }]);
    const events = await rows("SELECT payload FROM outbox WHERE type = 'business_day.closed'");
    expect(events).toHaveLength(1);
    expect((events[0]?.['payload'] as { data: unknown }).data).toEqual({
      venue_id: BAR_PRAZA_VENUE_ID,
      business_date: '2026-11-19',
    });
  });

  it('closes the day before today in Madrid when no date is given', async () => {
    const res = await post();
    expect(res.body).toMatchObject({ run_key: '2026-11-19', status: 'done' });
  });

  it('answers 409 job_running while another runner holds the same day', async () => {
    await db.pool.query(
      "INSERT INTO jobs (name, run_key, status, started_at) VALUES ('close-business-day', '2026-11-18', 'running', NOW(3))",
    );
    const res = await post({ business_date: '2026-11-18' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('job_running');
  });

  it('runs a failed day again', async () => {
    await db.pool.query(
      "INSERT INTO jobs (name, run_key, status, started_at, error) VALUES ('close-business-day', '2026-11-17', 'failed', NOW(3), 'boom')",
    );
    const res = await post({ business_date: '2026-11-17' });
    expect(res.body.status).toBe('done');
    expect(await rows("SELECT error FROM jobs WHERE run_key = '2026-11-17'")).toEqual([{ error: null }]);
  });

  it('rejects an invalid business date with 400', async () => {
    const res = await post({ business_date: '19/11/2026' });
    expect(res.status).toBe(400);
  });

  it('answers 401 without a token and 403 without the jobs.run scope', async () => {
    expect((await request(app).post(route)).status).toBe(401);
    expect((await post(undefined, 'exports.write')).status).toBe(403);
  });

  it('answers 403 to a staff cookie, even with a valid service token', async () => {
    const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms: ['*'] })}`;
    const token = await jwks.signServiceToken({ sub: 'scheduler', scope: 'jobs.run' });
    expect((await request(app).post(route).set('Cookie', cookie)).status).toBe(403);
    expect((await request(app).post(route).set('Cookie', cookie).set('Authorization', `Bearer ${token}`)).status).toBe(
      403,
    );
  });
});

describe('closeBusinessDay', () => {
  it('marks the run failed and rethrows when the event cannot be written', async () => {
    const broken = { enqueue: () => Promise.reject(new Error('outbox down')) };
    await expect(closeBusinessDay(db.pool, broken, BAR_PRAZA_VENUE_ID, '2026-11-16')).rejects.toThrow('outbox down');
    expect(await rows("SELECT status, error FROM jobs WHERE run_key = '2026-11-16'")).toEqual([
      { status: 'failed', error: 'outbox down' },
    ]);
  });
});
