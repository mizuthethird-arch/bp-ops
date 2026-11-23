import {
  createAudit,
  createBroker,
  createOutbox,
  createRelay,
  withTransaction,
  type Broker,
  type Consumer,
  type Relay,
} from '@barpraza/service-kit';
import { startMysql, startRabbit, type MysqlHandle, type RabbitHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAuditConsumer } from '../src/consumers/audit.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let rabbit: RabbitHandle;
let broker: Broker;
let relay: Relay;
let consumer: Consumer;
const errors: unknown[] = [];

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  rabbit = await startRabbit();
  broker = createBroker(rabbit.url, { declareExchanges: true });
  relay = createRelay({ pool: db.pool, broker, intervalMs: 50 });
  relay.start();
  consumer = await startAuditConsumer(db.pool, broker, (error) => errors.push(error));
});
afterAll(async () => {
  await consumer.stop();
  await relay.stop();
  await broker.close();
  await rabbit.stop();
  await db.drop();
  await mysql.stop();
});
beforeEach(async () => {
  await db.pool.query('DELETE FROM audit_log');
});

const identityAudit = createAudit(createOutbox({ producer: 'identity', venueId: 'bar-praza' }));
const venueAudit = createAudit(createOutbox({ producer: 'venue', venueId: 'bar-praza' }));

async function waitForRows(where: string, params: string[]): Promise<RowDataPacket[]> {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    const [rows] = await db.pool.query<RowDataPacket[]>(`SELECT * FROM audit_log WHERE ${where}`, params);
    if (rows.length > 0) return rows;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no audit_log row for ${where}`);
}

const monolithTypes = [
  ['login.succeeded', identityAudit, 'staff', 'staff-1', 'session', 'session-1', { userId: 'user-1' }],
  ['login.failed', identityAudit, 'user', 'user-1', 'user', 'user-1', { reason: 'invalid_credentials' }],
  ['session.revoked', identityAudit, 'user', 'user-1', 'session', 'session-1', { sessionId: 'session-1' }],
  ['password.reset', identityAudit, 'user', 'user-1', 'user', 'user-1', { userId: 'user-1' }],
  ['pin.self_reset', identityAudit, 'staff', 'staff-1', 'staff', 'staff-1', { staffId: 'staff-1' }],
  ['venue.pause', venueAudit, 'staff', 'staff-1', 'venue', 'bar-praza', { duration: '15m' }],
  ['venue.resume', venueAudit, 'staff', 'staff-1', 'venue', 'bar-praza', { staffId: 'staff-1' }],
] as const;

describe('audit.entry consumer', () => {
  it.each(monolithTypes)(
    'stores %s as one ops.audit_log row through the outbox',
    async (action, audit, actorKind, actorId, entity, entityId, data) => {
      await withTransaction(db.pool, (tx) =>
        audit(tx, {
          action,
          actor_kind: actorKind,
          actor_id: actorId,
          entity,
          entity_id: entityId,
          data,
          request_id: 'req-1',
          ip_hash: 'abc123',
        }),
      );
      const rows = await waitForRows('action = ?', [action]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        venue_id: 'bar-praza',
        service: action.startsWith('venue.') ? 'venue' : 'identity',
        actor_kind: actorKind,
        actor_id: actorId,
        entity,
        entity_id: entityId,
        data,
        ip_hash: 'abc123',
        request_id: 'req-1',
      });
    },
  );

  it('stores an entry without actor or entity, like login.rate_limited', async () => {
    await withTransaction(db.pool, (tx) => identityAudit(tx, { action: 'login.rate_limited' }));
    const [row] = await waitForRows('action = ?', ['login.rate_limited']);
    expect(row).toMatchObject({ actor_kind: null, actor_id: null, entity: null, entity_id: null, data: {} });
  });

  it('keeps no password, pin, token, code or cookie value in any row', async () => {
    const data = {
      password: 'hunter2',
      pin: '4821',
      token: 'tok-9f',
      code: '918273',
      cookie: 'sid-77',
      reason: 'forgot',
    };
    await withTransaction(db.pool, (tx) => identityAudit(tx, { action: 'password.reset', data }));
    const [row] = await waitForRows('action = ?', ['password.reset']);
    const text = JSON.stringify(row);
    for (const secret of ['hunter2', '4821', 'tok-9f', '918273', 'sid-77']) expect(text).not.toContain(secret);
    expect(row?.['data']).toMatchObject({ password: '[REDACTED]', reason: 'forgot' });
  });

  it('stores staff.signed_in as an audit row of the staff member', async () => {
    const outbox = createOutbox({ producer: 'identity', venueId: 'bar-praza' });
    await withTransaction(db.pool, (tx) =>
      outbox.enqueue(tx, 'staff.signed_in', {
        staff_id: 'staff-2',
        device_id: 'device-1',
        method: 'pin',
        surface: 'console',
      }),
    );
    const [row] = await waitForRows('action = ?', ['staff.signed_in']);
    expect(row).toMatchObject({
      service: 'identity',
      actor_kind: 'staff',
      actor_id: 'staff-2',
      entity: 'device',
      entity_id: 'device-1',
      data: { method: 'pin', surface: 'console' },
    });
  });

  it('stores device.revoked with the person who revoked it as actor', async () => {
    const outbox = createOutbox({ producer: 'identity', venueId: 'bar-praza' });
    await withTransaction(db.pool, (tx) =>
      outbox.enqueue(tx, 'device.revoked', { device_id: 'device-1', venue_id: 'bar-praza', revoked_by: 'owner-1' }),
    );
    const [row] = await waitForRows('action = ?', ['device.revoked']);
    expect(row).toMatchObject({
      actor_kind: 'staff',
      actor_id: 'owner-1',
      entity: 'device',
      entity_id: 'device-1',
      venue_id: 'bar-praza',
    });
  });

  it('stores one row when the same message is delivered twice', async () => {
    await withTransaction(db.pool, (tx) =>
      identityAudit(tx, { action: 'session.revoked', entity: 'session', entity_id: 'dup-1' }),
    );
    await waitForRows('action = ?', ['session.revoked']);
    await db.pool.query('UPDATE outbox SET published_at = NULL');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?', [
      'session.revoked',
    ]);
    expect(rows[0]?.['n']).toBe(1);
    expect(errors).toEqual([]);
  });
});
