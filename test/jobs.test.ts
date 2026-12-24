import { createAuth, createLogger, type Broker, type Outbox } from '@barpraza/service-kit';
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { approvalsSettings, CSRF_COOKIE, noSync, ORIGIN } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';
import type { ObjectStore } from '../src/ports/object-store.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;
let appWithoutAudit: ReturnType<typeof buildApp>;
let now: Date;

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('http://s3.test/x') };
const enqueueAllButAudit = ((conn, type, data) =>
  type === 'audit.entry'
    ? Promise.reject(new Error('no audit'))
    : jobsSettings.outbox.enqueue(conn, type, data)) as Outbox['enqueue'];

const LIST = '/api/v1/jobs';
const CLOSE = '/api/v1/jobs/close-business-day';
const REPORT = '/internal/job-runs';
const NEVER_RAN = [
  { name: 'close-business-day', runs_at: '06:00', status: null, last_run_at: null },
  { name: 'forecast', runs_at: '04:15', status: null, last_run_at: null },
  { name: 'weather-sync', runs_at: '04:00', status: null, last_run_at: null },
  { name: 'cost-refresh', runs_at: '05:00', status: null, last_run_at: null },
  { name: 'cleanup-unconfirmed-photos', runs_at: '03:00', status: null, last_run_at: null },
];

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const build = (outbox = jobsSettings.outbox) => {
    const jobs = { ...jobsSettings, outbox, now: () => now };
    return buildApp('bp-ops', db.pool, createLogger('silent'), broker, auth, store, jobs, approvalsSettings(), noSync);
  };
  app = build();
  appWithoutAudit = build({ enqueue: enqueueAllButAudit });
});
afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  now = new Date('2026-11-20T12:00:00Z');
  await db.pool.query('DELETE FROM jobs');
  await db.pool.query('DELETE FROM outbox');
});

const signIn = (perms = ['settings.manage']) => jwks.signStaffToken({ role: 'owner', perms, sub: 'staff-owner' });

async function rows(sql: string): Promise<RowDataPacket[]> {
  const [result] = await db.pool.query<RowDataPacket[]>(sql);
  return result;
}

const savedRuns = () => rows('SELECT name, run_key, status, started_at, finished_at, error FROM jobs ORDER BY run_key');

async function events(type: string): Promise<Record<string, unknown>[]> {
  const sent = await rows('SELECT type, payload FROM outbox');
  return sent.filter((row) => row['type'] === type).map((row) => row['payload'].data);
}

async function addRun(
  name: string,
  runKey: string,
  status: string,
  startedAt: string,
  finishedAt: string | null = null,
  error: string | null = null,
): Promise<void> {
  await db.pool.query('INSERT INTO jobs (name, run_key, status, started_at, finished_at, error) VALUES (?)', [
    [name, runKey, status, new Date(startedAt), finishedAt && new Date(finishedAt), error],
  ]);
}

describe('GET /jobs', () => {
  const list = async (token?: string) =>
    request(app)
      .get(LIST)
      .set('Cookie', `bp_staff=${token ?? (await signIn())}`);

  it('lists the five jobs with their times when nothing ever ran', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getJobs');
    expect(res.body).toEqual({ items: NEVER_RAN });
  });

  it('is never cached', async () => {
    expect((await list()).headers['cache-control']).toBe('no-store');
  });

  it('shows a done, a failed and a running job, and never the text of an error', async () => {
    await addRun('close-business-day', '2026-11-19', 'done', '2026-11-20T05:00:00.000Z', '2026-11-20T05:00:02.000Z');
    await addRun('forecast', '2026-11-20', 'failed', '2026-11-20T03:15:00.000Z', '2026-11-20T03:15:09.000Z', 'boom');
    await addRun('cost-refresh', '2026-11-20', 'running', '2026-11-20T04:00:00.000Z');

    const res = await list();
    expectMatchesOpenApi(res, 'ops', 'getJobs');
    expect(res.body.items).toEqual([
      { name: 'close-business-day', runs_at: '06:00', status: 'done', last_run_at: '2026-11-20T05:00:02.000Z' },
      { name: 'forecast', runs_at: '04:15', status: 'failed', last_run_at: '2026-11-20T03:15:09.000Z' },
      NEVER_RAN[2],
      { name: 'cost-refresh', runs_at: '05:00', status: 'running', last_run_at: '2026-11-20T04:00:00.000Z' },
      NEVER_RAN[4],
    ]);
    expect(res.text).not.toContain('boom');
  });

  it('shows the run that started last, not the one of the last date', async () => {
    await addRun('close-business-day', '2026-11-19', 'done', '2026-11-20T05:00:00.000Z', '2026-11-20T05:00:02.000Z');
    await addRun('close-business-day', '2026-11-17', 'failed', '2026-11-20T09:00:00.000Z', '2026-11-20T09:00:01.000Z');
    await addRun('close-business-day', '2026-11-18', 'done', '2026-11-19T05:00:00.000Z', '2026-11-19T05:00:02.000Z');
    const res = await list();
    expect(res.body.items).toHaveLength(5);
    expect(res.body.items[0]).toMatchObject({ status: 'failed', last_run_at: '2026-11-20T09:00:01.000Z' });
  });

  it('leaves out a job that is not in the schedule', async () => {
    await addRun('retention', '2026-11-20', 'done', '2026-11-20T05:00:00.000Z', '2026-11-20T05:00:02.000Z');
    expect((await list()).body).toEqual({ items: NEVER_RAN });
  });

  it('answers 401 to no token and to a customer', async () => {
    expect((await request(app).get(LIST)).status).toBe(401);
    expect((await list(await jwks.signCustomerToken())).status).toBe(401);
  });

  it('needs settings.manage', async () => {
    expect((await list(await signIn(['audit.view']))).status).toBe(403);
  });
});

describe('POST /jobs/close-business-day', () => {
  const close = async (token?: string, target = app) =>
    request(target)
      .post(CLOSE)
      .set('Cookie', `bp_staff=${token ?? (await signIn())}; ${CSRF_COOKIE}=token`)
      .set({ Origin: ORIGIN, 'X-CSRF-Token': 'token' });

  async function expectNothingWritten() {
    expect(await savedRuns()).toEqual([]);
    expect(await rows('SELECT type FROM outbox')).toEqual([]);
  }

  it.each([
    ['before 06:00 in Madrid', '2026-11-20T04:59:59.999Z', '2026-11-18'],
    ['at 06:00 in Madrid', '2026-11-20T05:00:00.000Z', '2026-11-19'],
  ])('%s closes the last day that is over, and audits who asked', async (_name, at, date) => {
    now = new Date(at);
    const res = await close();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'postJobsCloseBusinessDay');
    expect(res.body).toEqual({ name: 'close-business-day', run_key: date, status: 'done' });
    expect(await savedRuns()).toEqual([expect.objectContaining({ run_key: date, status: 'done' })]);
    expect(await events('business_day.closed')).toEqual([{ venue_id: jobsSettings.venueId, business_date: date }]);
    expect(await events('audit.entry')).toEqual([
      expect.objectContaining({
        actor_kind: 'staff',
        actor_id: 'staff-owner',
        action: 'business_day.close_requested',
        entity: 'business_day',
        entity_id: date,
        data: {},
      }),
    ]);
  });

  it('answers done for a closed day and publishes it once', async () => {
    const first = await close();
    const second = await close();
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await events('business_day.closed')).toHaveLength(1);
  });

  it('answers 409 job_running while the nightly job closes the same day', async () => {
    await addRun('close-business-day', '2026-11-19', 'running', '2026-11-20T05:00:00.000Z');
    const res = await close();
    expect(res.status).toBe(409);
    expectMatchesOpenApi(res, 'ops', 'postJobsCloseBusinessDay');
    expect(res.body.error.code).toBe('job_running');
    expect(await events('business_day.closed')).toEqual([]);
  });

  it('runs a failed day again', async () => {
    const start = '2026-11-20T05:00:00.000Z';
    await addRun('close-business-day', '2026-11-19', 'failed', start, start, 'boom');
    expect((await close()).body).toMatchObject({ run_key: '2026-11-19', status: 'done' });
    expect(await savedRuns()).toEqual([expect.objectContaining({ status: 'done', error: null })]);
    expect(await events('business_day.closed')).toHaveLength(1);
  });

  it('closes nothing when the audit entry cannot be written', async () => {
    expect((await close(undefined, appWithoutAudit)).status).toBe(500);
    await expectNothingWritten();
  });

  it.each([
    ['no CSRF header', { Origin: ORIGIN }],
    ['another CSRF token', { Origin: ORIGIN, 'X-CSRF-Token': 'other' }],
    ['another origin', { Origin: 'https://evil.test', 'X-CSRF-Token': 'token' }],
  ])('refuses %s', async (_name, headers) => {
    const res = await request(app)
      .post(CLOSE)
      .set('Cookie', `bp_staff=${await signIn()}; ${CSRF_COOKIE}=token`)
      .set(headers);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
    await expectNothingWritten();
  });

  it('answers 401 to no token and to a customer', async () => {
    expect((await request(app).post(CLOSE)).status).toBe(401);
    expect((await close(await jwks.signCustomerToken())).status).toBe(401);
    await expectNothingWritten();
  });

  it('needs settings.manage', async () => {
    const res = await close(await signIn(['audit.view']));
    expect(res.status).toBe(403);
    expect(res.body.error.code).not.toBe('csrf');
    await expectNothingWritten();
  });
});

describe('POST /internal/job-runs', () => {
  const RUN = {
    name: 'forecast',
    status: 'done',
    started_at: '2026-11-20T03:15:00.000Z',
    finished_at: '2026-11-20T03:15:09.000Z',
  };
  const report = async (body: object, scope = 'jobs.run') =>
    request(app)
      .post(REPORT)
      .set('Authorization', `Bearer ${await jwks.signServiceToken({ sub: 'scheduler', scope })}`)
      .send(body);

  it.each(['forecast', 'weather-sync', 'cost-refresh', 'cleanup-unconfirmed-photos'])(
    'saves a run of %s',
    async (name) => {
      const res = await report({ ...RUN, name });
      expect(res.status).toBe(204);
      expectMatchesOpenApi(res, 'ops', 'postInternalJobRuns');
      expect(res.text).toBe('');
      expect(await savedRuns()).toEqual([
        {
          name,
          run_key: '2026-11-20',
          status: 'done',
          started_at: new Date(RUN.started_at),
          finished_at: new Date(RUN.finished_at),
          error: null,
        },
      ]);
    },
  );

  it('replaces the run of the same day', async () => {
    const again = { ...RUN, started_at: '2026-11-20T08:00:00.000Z', finished_at: '2026-11-20T08:00:05.000Z' };
    await report({ ...RUN, status: 'failed' });
    expect((await report(again)).status).toBe(204);
    expect(await savedRuns()).toEqual([
      expect.objectContaining({
        status: 'done',
        started_at: new Date(again.started_at),
        finished_at: new Date(again.finished_at),
      }),
    ]);
  });

  it.each([
    ['2026-11-19T22:59:59.000Z', '2026-11-19'],
    ['2026-11-19T23:00:00.000Z', '2026-11-20'],
    ['2026-06-30T21:59:59.000Z', '2026-06-30'],
    ['2026-06-30T22:00:00.000Z', '2026-07-01'],
  ])('saves a run that started at %s under its date in Madrid, %s', async (startedAt, runKey) => {
    expect((await report({ ...RUN, started_at: startedAt, finished_at: startedAt })).status).toBe(204);
    expect(await savedRuns()).toEqual([expect.objectContaining({ run_key: runKey })]);
  });

  it.each([
    ['the close of the day, which ops records itself', { ...RUN, name: 'close-business-day' }],
    ['an unknown job', { ...RUN, name: 'other' }],
    ['no name', { ...RUN, name: undefined }],
    ['a run that is not over', { ...RUN, status: 'running' }],
    ['no status', { ...RUN, status: undefined }],
    ['a field that is not in the contract', { ...RUN, error: 'boom' }],
    ['a start that is not a date', { ...RUN, started_at: 'yesterday' }],
    ['a start without a time', { ...RUN, started_at: '2026-11-20' }],
    ['no start', { ...RUN, started_at: undefined }],
    ['an end that is not a date', { ...RUN, finished_at: '2026-13-40T00:00:00.000Z' }],
    ['no end', { ...RUN, finished_at: undefined }],
    ['an end before the start', { ...RUN, finished_at: '2026-11-20T03:14:59.999Z' }],
  ])('refuses %s with 400', async (_name, body) => {
    const res = await report(body);
    expect(res.status).toBe(400);
    expectMatchesOpenApi(res, 'ops', 'postInternalJobRuns');
    expect(res.body.error.code).toBe('validation_error');
    expect(await savedRuns()).toEqual([]);
  });

  it('answers 401 without a token and 403 without the jobs.run scope', async () => {
    expect((await request(app).post(REPORT).send(RUN)).status).toBe(401);
    expect((await report(RUN, 'flags.read')).status).toBe(403);
    expect(await savedRuns()).toEqual([]);
  });

  it('answers 403 to a staff cookie, even with a valid service token', async () => {
    const cookie = `bp_staff=${await signIn(['*'])}`;
    const token = await jwks.signServiceToken({ sub: 'scheduler', scope: 'jobs.run' });
    const withToken = request(app).post(REPORT).set('Cookie', cookie).set('Authorization', `Bearer ${token}`);
    expect((await request(app).post(REPORT).set('Cookie', cookie).send(RUN)).status).toBe(403);
    expect((await withToken.send(RUN)).status).toBe(403);
    expect(await savedRuns()).toEqual([]);
  });
});
