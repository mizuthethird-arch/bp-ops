import { randomUUID } from 'node:crypto';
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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { ServiceUnavailable } from '../src/ports/approval-services.js';
import { approvalsSettings, CSRF_COOKIE, noSync, ORIGIN } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';

const MINUTE = 60_000;
const START = Date.parse('2026-12-23T20:00:00.000Z');
const ORDER_ID = randomUUID();
const LINE_ID = randomUUID();
const OWNER = { id: 'staff-owner', name: 'Xoán Rial' };
const CANCEL = { action: 'cancel', order_id: ORDER_ID, reason: 'Cocina saturada' };
const COMP = {
  action: 'comp',
  order_id: ORDER_ID,
  comp: { kind: 'lines', lines: [{ line_id: LINE_ID, qty: 2 }], reason: 'regular_customer' },
};
const PIN = { decision: 'approve', approver_id: OWNER.id, pin: '4821' };

const services = { listPeopleWith: vi.fn(), checkPin: vi.fn(), findOrder: vi.fn(), run: vi.fn() };
const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;
let now: number;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const settings = approvalsSettings(db.pool, services, () => new Date(now));
  app = buildApp('bp-ops', db.pool, createLogger('silent'), broker, auth, {} as never, jobsSettings, settings, noSync);
});
beforeEach(async () => {
  now = START;
  await db.pool.query('DELETE FROM approvals');
  await db.pool.query('DELETE FROM outbox');
  vi.resetAllMocks();
  services.listPeopleWith.mockResolvedValue([OWNER]);
  services.checkPin.mockResolvedValue({ result: 'ok' });
  services.findOrder.mockResolvedValue({
    venueId: BAR_PRAZA_VENUE_ID,
    number: '43',
    status: 'new',
    lines: [{ id: LINE_ID, name: 'Albariño · copa' }],
  });
  services.run.mockResolvedValue(null);
});
afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});

async function call(method: 'get' | 'post', path = '', body?: object, perms = ['orders.take', 'audit.view']) {
  const token = await jwks.signStaffToken({ role: 'floor', perms, sub: 'user-brais', name: 'Brais Otero' });
  const agent = request(app);
  return agent[method](`/api/v1/approvals${path}`)
    .set('Cookie', `bp_staff=${token}; ${CSRF_COOKIE}=token`)
    .set('Origin', ORIGIN)
    .set('X-CSRF-Token', 'token')
    .send(body);
}

const ask = async (body: object = CANCEL) => {
  const res = await call('post', '', body);
  expect(res.status).toBe(201);
  return String(res.body.approval.id);
};
const decide = (id: string, body: object = PIN) => call('post', `/${id}/decide`, body);
const pending = async () => ((await call('get')).body.items as { id: string }[]).map(({ id }) => id);

async function audits(): Promise<Record<string, unknown>[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>("SELECT payload FROM outbox WHERE type = 'audit.entry'");
  return rows.map((row) => row['payload'].data);
}

describe('POST /approvals', () => {
  it('saves a cancel for 10 minutes and says who can approve it', async () => {
    const res = await call('post', '', CANCEL);
    expect(res.status).toBe(201);
    expectMatchesOpenApi(res, 'ops', 'postApprovals');
    expect(res.body).toEqual({
      approval: {
        id: expect.any(String),
        action: 'cancel',
        order_id: ORDER_ID,
        order_number: '43',
        detail: 'Cocina saturada',
        status: 'pending',
        requested_by_name: 'Brais Otero',
        decided_by_name: null,
        created_at: '2026-12-23T20:00:00.000Z',
        expires_at: '2026-12-23T20:10:00.000Z',
      },
      approvers: [OWNER],
    });
    expect(services.listPeopleWith).toHaveBeenCalledWith('orders.cancel');
  });

  it.each([
    [COMP.comp, '2× Albariño · copa · Cliente habitual'],
    [{ ...COMP.comp, lines: [{ line_id: randomUUID(), qty: 1 }] }, '1× Línea · Cliente habitual'],
    [{ kind: 'percent', percent: 15, reason: 'long_wait' }, '15 % del total · Espera larga'],
    [{ kind: 'amount', amount_cents: 550, reason: 'bar_error' }, '5,50 € · Error del bar'],
    [{ kind: 'amount', amount_cents: 5, reason: 'staff' }, '0,05 € · Personal'],
  ])('describes the comp %j', async (comp, detail) => {
    const res = await call('post', '', { ...COMP, comp });
    expect(res.body.approval.detail).toBe(detail);
    expect(services.listPeopleWith).toHaveBeenCalledWith('payments.comp');
  });

  it.each(['open', 'collected', 'paid', 'cancelled'])('takes no cancel of an order that is %s', async (status) => {
    services.findOrder.mockResolvedValue({ venueId: BAR_PRAZA_VENUE_ID, number: '43', status, lines: [] });
    const res = await call('post', '', CANCEL);
    expect(res.status).toBe(409);
    expectMatchesOpenApi(res, 'ops', 'postApprovals');
    expect(res.body.error).toMatchObject({ code: 'action_refused', details: { code: 'invalid_transition' } });
    expect(await pending()).toEqual([]);
  });

  it.each(['new', 'preparing', 'ready'])('takes a cancel of an order that is %s', async (status) => {
    services.findOrder.mockResolvedValue({ venueId: BAR_PRAZA_VENUE_ID, number: '43', status, lines: [] });
    await ask();
  });

  it('takes a comp of an open ticket', async () => {
    services.findOrder.mockResolvedValue({ venueId: BAR_PRAZA_VENUE_ID, number: '43', status: 'open', lines: [] });
    await ask(COMP);
  });

  it('refuses the same action on the order while it waits, and takes another one', async () => {
    await ask();
    const again = await call('post', '', CANCEL);
    expect(again.status).toBe(409);
    expectMatchesOpenApi(again, 'ops', 'postApprovals');
    expect(again.body.error.code).toBe('already_requested');
    await ask(COMP);
  });

  it('can be asked again once decided or expired', async () => {
    await decide(await ask(), { decision: 'reject' });
    await ask();
    now += 10 * MINUTE;
    await ask();
  });

  it('answers 404 for an unknown order and for an order of another venue', async () => {
    services.findOrder.mockResolvedValueOnce(null);
    expect((await call('post', '', CANCEL)).status).toBe(404);
    services.findOrder.mockResolvedValueOnce({ venueId: randomUUID(), number: '1', status: 'new', lines: [] });
    expect((await call('post', '', CANCEL)).status).toBe(404);
    expect(await pending()).toEqual([]);
  });

  it('writes nothing when another service cannot be asked', async () => {
    services.findOrder.mockRejectedValueOnce(new ServiceUnavailable());
    const res = await call('post', '', CANCEL);
    expect(res.status).toBe(503);
    expectMatchesOpenApi(res, 'ops', 'postApprovals');
    expect(await pending()).toEqual([]);
  });

  it('answers 500 and saves nothing when the request does not fit', async () => {
    services.findOrder.mockResolvedValueOnce({
      venueId: BAR_PRAZA_VENUE_ID,
      number: '9'.repeat(30),
      status: 'new',
      lines: [],
    });
    expect((await call('post', '', CANCEL)).status).toBe(500);
    expect(await pending()).toEqual([]);
  });

  it.each([
    [{ ...CANCEL, reason: ' ' }],
    [{ ...CANCEL, order_id: 'x' }],
    [{ ...CANCEL, staff_id: 'me' }],
    [{ action: 'refund', order_id: ORDER_ID }],
    [{ ...COMP, comp: { kind: 'percent', percent: 101, reason: 'staff' } }],
    [{ ...COMP, comp: { kind: 'lines', lines: [], reason: 'staff' } }],
  ])('refuses %j with 400', async (body) => {
    expect((await call('post', '', body)).status).toBe(400);
  });

  it('needs orders.take and the CSRF header', async () => {
    expect((await call('post', '', CANCEL, ['audit.view'])).status).toBe(403);
    const token = await jwks.signStaffToken({ role: 'floor', perms: ['orders.take'] });
    const res = await request(app).post('/api/v1/approvals').set('Cookie', `bp_staff=${token}`).send(CANCEL);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf');
  });

  it('keeps an empty name when the token has none', async () => {
    const token = await jwks.signStaffToken({ role: 'floor', perms: ['orders.take'] });
    const res = await request(app)
      .post('/api/v1/approvals')
      .set('Cookie', `bp_staff=${token}; ${CSRF_COOKIE}=token`)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', 'token')
      .send(CANCEL);
    expect(res.body.approval.requested_by_name).toBe('');
  });
});

describe('GET /approvals', () => {
  it('lists the waiting ones, oldest first, without the expired and decided ones', async () => {
    const first = await ask();
    now += 5 * MINUTE;
    const second = await ask(COMP);
    const res = await call('get');
    expectMatchesOpenApi(res, 'ops', 'getApprovals');
    expect(await pending()).toEqual([first, second]);
    now += 5 * MINUTE;
    expect(await pending()).toEqual([second]);
    await decide(second, { decision: 'reject' });
    expect(await pending()).toEqual([]);
  });

  it('needs audit.view', async () => {
    expect((await call('get', '', undefined, ['orders.take'])).status).toBe(403);
  });
});

describe('POST /approvals/{id}/decide', () => {
  it.each([
    ['cancel', CANCEL],
    ['comp', COMP],
  ])('runs the %s once in the name of the approver and audits it', async (action, input) => {
    const id = await ask(input);
    const res = await decide(id);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'postApprovalsByIdDecide');
    expect(res.body).toMatchObject({ status: 'approved', decided_by_name: 'Xoán Rial' });
    expect(services.checkPin).toHaveBeenCalledWith(OWNER.id, '4821');
    expect(services.run).toHaveBeenCalledExactlyOnceWith(input, OWNER, BAR_PRAZA_VENUE_ID, id);
    expect(await audits()).toEqual([
      expect.objectContaining({
        actor_id: OWNER.id,
        action: 'approval.approved',
        entity: 'order',
        entity_id: ORDER_ID,
        data: expect.objectContaining({ action, requested_by: 'Brais Otero', decided_by: 'Xoán Rial' }),
      }),
    ]);
    const again = await decide(id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_decided');
  });

  it('never keeps or shows the PIN', async () => {
    await decide(await ask());
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM approvals');
    expect(JSON.stringify([rows, await audits()])).not.toContain('4821');
  });

  it('rejects without a PIN and audits who did it', async () => {
    const res = await decide(await ask(), { decision: 'reject' });
    expect(res.body).toMatchObject({ status: 'rejected', decided_by_name: 'Brais Otero' });
    expect(services.run).not.toHaveBeenCalled();
    expect((await audits())[0]).toMatchObject({ action: 'approval.rejected', actor_id: 'user-brais' });
  });

  it('answers 410 after 10 minutes, also with the right PIN', async () => {
    const id = await ask();
    now += 10 * MINUTE;
    const res = await decide(id);
    expect(res.status).toBe(410);
    expectMatchesOpenApi(res, 'ops', 'postApprovalsByIdDecide');
    expect(res.body.error.code).toBe('approval_expired');
    expect(services.checkPin).not.toHaveBeenCalled();
    expect(services.run).not.toHaveBeenCalled();
  });

  it('still works one second before it expires', async () => {
    const id = await ask();
    now += 10 * MINUTE - 1000;
    expect((await decide(id)).status).toBe(200);
  });

  it.each([
    [{ result: 'wrong_pin', attemptsLeft: 3 }, 401, { code: 'wrong_pin', attempts_left: 3 }],
    [{ result: 'locked', lockedUntil: '2026-12-23T20:15:00.000Z' }, 423, { code: 'locked' }],
    [{ result: 'no_pin' }, 409, { code: 'pin_not_set' }],
    [null, 403, { code: 'not_allowed_to_approve' }],
  ])('refuses when identity says %j, and it still waits', async (check, status, error) => {
    services.checkPin.mockResolvedValue(check);
    const id = await ask();
    const res = await decide(id);
    expect(res.status).toBe(status);
    expectMatchesOpenApi(res, 'ops', 'postApprovalsByIdDecide');
    expect(res.body.error).toMatchObject(error);
    expect(services.run).not.toHaveBeenCalled();
    expect(await pending()).toEqual([id]);
  });

  it('refuses a person without the permission before checking a PIN', async () => {
    const res = await decide(await ask(), { ...PIN, approver_id: 'staff-iago' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('not_allowed_to_approve');
    expect(services.checkPin).not.toHaveBeenCalled();
  });

  it('keeps it waiting when the action could not be asked, and a second try runs it', async () => {
    services.run.mockRejectedValueOnce(new ServiceUnavailable());
    const id = await ask();
    const res = await decide(id);
    expect(res.status).toBe(503);
    expectMatchesOpenApi(res, 'ops', 'postApprovalsByIdDecide');
    expect(await pending()).toEqual([id]);
    expect((await decide(id)).status).toBe(200);
  });

  it('closes it as failed when the order refuses the action', async () => {
    services.run.mockResolvedValue('invalid_transition');
    const id = await ask();
    const res = await decide(id);
    expect(res.status).toBe(409);
    expectMatchesOpenApi(res, 'ops', 'postApprovalsByIdDecide');
    expect(res.body.error).toMatchObject({ code: 'action_refused', details: { code: 'invalid_transition' } });
    expect(await pending()).toEqual([]);
    expect((await audits())[0]).toMatchObject({
      action: 'approval.failed',
      data: expect.objectContaining({ refusal: 'invalid_transition' }),
    });
  });

  it('runs once when two people approve at the same time', async () => {
    const id = await ask();
    const statuses = (await Promise.all([decide(id), decide(id)])).map((res) => res.status);
    expect(statuses.sort()).toEqual([200, 409]);
    expect(services.run).toHaveBeenCalledOnce();
  });

  it('lets only one of two rejections win', async () => {
    const id = await ask();
    const reject = { decision: 'reject' };
    const statuses = (await Promise.all([decide(id, reject), decide(id, reject)])).map((res) => res.status);
    expect(statuses.sort()).toEqual([200, 409]);
  });

  it('answers 404 for an unknown approval and for one of another venue', async () => {
    expect((await decide(randomUUID())).status).toBe(404);
    const id = await ask();
    await db.pool.query('UPDATE approvals SET venue_id = ?', [randomUUID()]);
    expect((await decide(id)).status).toBe(404);
  });

  it.each([
    [{ decision: 'approve' }],
    [{ ...PIN, pin: '12' }],
    [{ ...PIN, pin: 4821 }],
    [{ decision: 'maybe' }],
    [{ decision: 'reject', pin: '4821' }],
  ])('refuses %j with 400', async (body) => {
    expect((await decide(randomUUID(), body)).status).toBe(400);
  });

  it('needs orders.take', async () => {
    expect((await call('post', `/${randomUUID()}/decide`, PIN, ['audit.view'])).status).toBe(403);
  });

  it('answers 500 when something else breaks', async () => {
    services.listPeopleWith.mockResolvedValueOnce([OWNER]).mockRejectedValueOnce(new Error('bug'));
    expect((await decide(await ask())).status).toBe(500);
  });
});
