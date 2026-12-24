import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { forgetOldAudit } from '../src/application/retention.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');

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
beforeEach(async () => {
  await db.pool.query('DELETE FROM audit_log');
});

const entry = (id: string, createdAt: Date) =>
  db.pool.query(
    "INSERT INTO audit_log (id, venue_id, service, action, data, created_at) VALUES (?, 'venue-1', 'venue', 'venue.pause', '{}', ?)",
    [id, createdAt],
  );

async function ids(): Promise<string[]> {
  const [rows] = await db.pool.query<RowDataPacket[]>('SELECT id FROM audit_log ORDER BY id');
  return rows.map((row) => String(row['id']));
}

describe('forgetOldAudit', () => {
  it('deletes an entry just after 12 months, not at the limit, and nothing the second time', async () => {
    await entry('over', new Date('2025-12-24T11:59:59.999Z'));
    await entry('at-limit', new Date('2025-12-24T12:00:00.000Z'));
    await entry('today', NOW);
    expect(await forgetOldAudit(db.pool, NOW)).toEqual({ auditEntries: 1 });
    expect(await ids()).toEqual(['at-limit', 'today']);
    expect(await forgetOldAudit(db.pool, NOW)).toEqual({ auditEntries: 0 });
  });

  it('counts 12 months back from a 29 February', async () => {
    await entry('over', new Date('2027-02-28T11:59:59.999Z'));
    await entry('at-limit', new Date('2027-02-28T12:00:00.000Z'));
    await forgetOldAudit(db.pool, new Date('2028-02-29T12:00:00.000Z'));
    expect(await ids()).toEqual(['at-limit']);
  });

  it('uses the time of the call by default', async () => {
    await entry('now', new Date());
    expect(await forgetOldAudit(db.pool)).toEqual({ auditEntries: 0 });
  });
});
