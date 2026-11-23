import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleAuditEvent } from '../src/consumers/audit.js';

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

const event = {
  id: '0b8f9d4e-5a52-4f0e-9c52-0f4f5f0a1b2c',
  type: 'audit.entry' as const,
  occurred_at: '2026-11-20T10:15:30.123Z',
  producer: 'venue',
  venue_id: 'bar-praza',
  data: {
    actor_kind: 'staff',
    actor_id: 'staff-1',
    action: 'venue.pause',
    entity: 'venue',
    entity_id: 'bar-praza',
    data: { duration: '15m' },
    ip_hash: null,
    request_id: null,
  },
};

describe('handleAuditEvent', () => {
  it('uses the event id as the row id and occurred_at as created_at, so a repeat adds no row', async () => {
    const conn = await db.pool.getConnection();
    await handleAuditEvent(event, conn);
    await handleAuditEvent(event, conn);
    conn.release();
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT id, created_at FROM audit_log');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['id']).toBe(event.id);
    expect((rows[0]?.['created_at'] as Date).toISOString()).toBe(event.occurred_at);
  });

  it('ignores an event type it does not store', async () => {
    const conn = await db.pool.getConnection();
    const other = { ...event, id: 'f0b8f9d4-5a52-4f0e-9c52-0f4f5f0a1b2c', type: 'venue.status' };
    await handleAuditEvent(other as never, conn);
    conn.release();
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT id FROM audit_log');
    expect(rows).toHaveLength(1);
  });
});
