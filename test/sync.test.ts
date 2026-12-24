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
import { createSync } from '../src/application/sync.js';
import type { MoveOrder } from '../src/ports/order-moves.js';
import { approvalsSettings, CSRF_COOKIE, ORIGIN } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
const moveOrder = vi.fn<MoveOrder>();
const START = new Date('2026-12-24T12:00:00.000Z');

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;
let now: Date;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const sync = createSync({ pool: db.pool, moveOrder, now: () => now });
  const settings = approvalsSettings(db.pool);
  app = buildApp('bp-ops', db.pool, createLogger('silent'), broker, auth, {} as never, jobsSettings, settings, sync);
});
afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  now = START;
  await db.pool.query('DELETE FROM sync_ops');
  moveOrder.mockReset().mockImplementation(({ to }) => Promise.resolve({ isApplied: true, status: to }));
});

const tap = (to = 'ready', order_id: string = randomUUID()) => ({
  id: randomUUID() as string,
  kind: 'order_status',
  order_id,
  to,
  tapped_at: '2026-12-24T11:58:00.000Z',
});
async function send(ops: unknown, perms = ['console.status'], csrf = 'token') {
  const staff = await jwks.signStaffToken({ role: 'staff', perms });
  return request(app)
    .post('/api/v1/sync')
    .set({ Origin: ORIGIN, 'X-CSRF-Token': csrf })
    .set('Cookie', `bp_staff=${staff}; ${CSRF_COOKIE}=token`)
    .send({ ops });
}
const results = (res: { body: { results: { result: string }[] } }) => res.body.results.map(({ result }) => result);

describe('POST /sync', () => {
  it('applies the taps in the order they were made', async () => {
    const order = randomUUID();
    const ops = [tap('preparing', order), tap('ready', order)];
    const res = await send(ops);
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'postSync');
    expect(res.body.results).toEqual([
      { id: ops[0]?.id, result: 'applied', status: 'preparing' },
      { id: ops[1]?.id, result: 'applied', status: 'ready' },
    ]);
    expect(moveOrder.mock.calls.map(([move]) => move.to)).toEqual(['preparing', 'ready']);
    expect(moveOrder.mock.calls[0]?.[0]).toMatchObject({ venueId: BAR_PRAZA_VENUE_ID, orderId: order });
  });

  it('applies each tap once, also when it comes twice in one request', async () => {
    const op = tap();
    await send([op, op]);
    expect((await send([op])).body.results).toEqual([{ id: op.id, result: 'applied', status: 'ready' }]);
    expect(moveOrder).toHaveBeenCalledOnce();
  });

  it('keeps the conflict of a tap and goes on with the others', async () => {
    moveOrder.mockResolvedValueOnce({ isApplied: false, status: 'cancelled' });
    const late = tap();
    const res = await send([late, tap()]);
    expect(res.body.results[0]).toEqual({ id: late.id, result: 'conflict', status: 'cancelled' });
    expect(results(res)).toEqual(['conflict', 'applied']);
    expect(results(await send([late]))).toEqual(['conflict']);
    expect(moveOrder).toHaveBeenCalledTimes(2);
  });

  it('stops at the first tap that cannot be tried, and takes it the next time', async () => {
    const ops = [tap(), tap(), tap()];
    moveOrder.mockResolvedValueOnce({ isApplied: true, status: 'ready' }).mockResolvedValueOnce(null);
    expect(results(await send(ops))).toEqual(['applied', 'retry', 'retry']);
    expect(moveOrder).toHaveBeenCalledTimes(2);
    expect(results(await send(ops))).toEqual(['applied', 'applied', 'applied']);
    expect(moveOrder).toHaveBeenCalledTimes(4);
  });

  it('notes who tapped and when, for 30 days', async () => {
    await send([tap()]);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT * FROM sync_ops');
    expect(rows).toMatchObject([{ to_status: 'ready', tapped_at: new Date('2026-12-24T11:58:00.000Z') }]);
    now = new Date(START.getTime() + 31 * 86_400_000);
    await send([tap()]);
    const [left] = await db.pool.query<RowDataPacket[]>('SELECT created_at FROM sync_ops');
    expect(left).toEqual([{ created_at: now }]);
  });

  it.each([
    ['nothing', []],
    ['too many', Array.from({ length: 51 }, () => tap())],
    ['another kind', [{ ...tap(), kind: 'payment' }]],
    ['a cancellation', [tap('cancelled')]],
    ['no list', 'x'],
    ['more fields', [{ ...tap(), amount: 1 }]],
  ])('refuses %s', async (_name, ops) => {
    const res = await send(ops);
    expect([res.status, res.body.error.code]).toEqual([422, 'validation_error']);
    expect(moveOrder).not.toHaveBeenCalled();
  });

  it('needs console.status and the CSRF token', async () => {
    expect((await send([tap()], ['orders.view'])).status).toBe(403);
    expect((await send([tap()], ['console.status'], 'other')).status).toBe(403);
    expect(moveOrder).not.toHaveBeenCalled();
  });
});
