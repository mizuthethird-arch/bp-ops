import { createLogger, createService, idempotent, pingDb } from '@barpraza/service-kit';
import { startMysql, type MysqlHandle, type TestDatabase } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let mysql: MysqlHandle;
let db: TestDatabase;
let runs = 0;

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
});
afterAll(async () => {
  await db.drop();
  await mysql.stop();
});

function app() {
  return createService({
    serviceName: 'bp-ops',
    logger: createLogger('silent'),
    ping: () => pingDb(db.pool),
    routes: (express) => {
      express.post(
        '/probe',
        idempotent(db.pool, 'probe', () => {
          runs += 1;
          return Promise.resolve({ status: 201, body: { runs } });
        }),
      );
    },
  });
}

describe('idempotency_keys of bp-ops with idempotent()', () => {
  it('stores the response in ops.idempotency_keys and replays it', async () => {
    const first = await request(app()).post('/probe').set('Idempotency-Key', 'k1').send({ a: 1 });
    const second = await request(app()).post('/probe').set('Idempotency-Key', 'k1').send({ a: 1 });
    expect(first.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(runs).toBe(1);
    const [rows] = await db.pool.query<RowDataPacket[]>('SELECT scope FROM idempotency_keys');
    expect(rows).toEqual([expect.objectContaining({ scope: 'probe' })]);
  });

  it('answers 422 idempotency_key_reused for the same key with another body', async () => {
    const res = await request(app()).post('/probe').set('Idempotency-Key', 'k1').send({ a: 2 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('idempotency_key_reused');
  });
});
