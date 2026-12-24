import { migrateDown, runMigrations } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let mysql: MysqlHandle;
let db: TestDatabase;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase();
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

async function schema(): Promise<string[]> {
  const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
  const names = tables.map((row) => String(Object.values(row)[0])).filter((name) => name !== 'schema_migrations');
  const shows: string[] = [];
  for (const name of names.sort()) {
    const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${name}\``);
    shows.push(String(rows[0]?.['Create Table']));
  }
  return shows;
}

describe('migrations', () => {
  it('creates the outbox, inbox and idempotency_keys tables', async () => {
    await runMigrations(db.pool, 'migrations');
    const [tables] = await db.pool.query<RowDataPacket[]>('SHOW TABLES');
    const names = tables.map((row) => String(Object.values(row)[0]));
    expect(names).toEqual(
      expect.arrayContaining([
        'outbox',
        'inbox',
        'idempotency_keys',
        'audit_log',
        'feature_flags',
        'exports',
        'share_links',
        'jobs',
      ]),
    );
  });

  it('gives outbox and inbox the columns that service-kit reads and writes', async () => {
    const columns = async (table: string): Promise<string[]> => {
      const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW COLUMNS FROM \`${table}\``);
      return rows.map((row) => String(row['Field']));
    };
    expect(await columns('outbox')).toEqual(['id', 'type', 'payload', 'occurred_at', 'published_at', 'attempts']);
    expect(await columns('inbox')).toEqual(['message_id', 'received_at']);
  });

  it('gives idempotency_keys the columns that idempotent() reads and writes', async () => {
    const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM idempotency_keys');
    expect(rows.map((row) => String(row['Field']))).toEqual(['key', 'scope', 'request_hash', 'response', 'expires_at']);
  });

  it('gives audit_log the columns the consumer writes and GET /audit-log reads', async () => {
    const [rows] = await db.pool.query<RowDataPacket[]>('SHOW COLUMNS FROM audit_log');
    expect(rows.map((row) => String(row['Field']))).toEqual([
      'id',
      'venue_id',
      'service',
      'actor_kind',
      'actor_id',
      'action',
      'entity',
      'entity_id',
      'data',
      'ip_hash',
      'request_id',
      'created_at',
    ]);
  });

  it.each([
    ['feature_flags', ['venue_id', 'key', 'enabled', 'updated_by', 'updated_at']],
    ['exports', ['id', 'venue_id', 'kind', 'status', 's3_key', 'requested_by', 'expires_at']],
    ['share_links', ['token_hash', 'kind', 'ref_id', 'expires_at']],
    ['jobs', ['name', 'run_key', 'status', 'started_at', 'finished_at', 'error']],
  ])('gives %s the columns of the blueprint', async (table, columns) => {
    const [rows] = await db.pool.query<RowDataPacket[]>(`SHOW COLUMNS FROM ${String(table)}`);
    expect(rows.map((row) => String(row['Field']))).toEqual(columns);
  });

  it('turns on the features of the first part, and keeps a flag somebody turned off', async () => {
    const flags = async () => {
      const [rows] = await db.pool.query<RowDataPacket[]>('SELECT `key`, enabled FROM feature_flags ORDER BY `key`');
      return rows.map((row) => [row['key'], row['enabled']]);
    };
    expect(await flags()).toEqual([
      ['channels.delivery', 1],
      ['channels.public_api', 1],
      ['channels.sms', 1],
      ['channels.whatsapp', 1],
      ['content.instagram', 1],
      ['growth.review_requests', 1],
      ['intel.ai_drafts', 1],
      ['intel.forecast', 1],
      ['procurement.margins', 1],
      ['procurement.purchase_orders', 1],
      ['procurement.supplier_invoices', 1],
      ['venue.google_hours', 1],
    ]);
    await db.pool.query("UPDATE feature_flags SET enabled = 0 WHERE `key` = 'intel.forecast'");
    await runMigrations(db.pool, 'migrations');
    expect(await flags()).toContainEqual(['intel.forecast', 0]);
  });

  it('gives the same schema after up, down and up', async () => {
    const first = await schema();
    await migrateDown(db.pool, 11, 'migrations');
    expect(await schema()).toEqual([]);
    await runMigrations(db.pool, 'migrations');
    expect(await schema()).toEqual(first);
  });
});
