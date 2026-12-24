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
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { ObjectStore } from '../src/ports/object-store.js';
import { approvalsSettings, noSync } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';

let mysql: MysqlHandle;
let db: TestDatabase;
let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;
let ownerCookie: string;

const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;

/** 120 rows for the bar, newest at minute 119, with three rows sharing each of the first minutes; 5 rows of another venue. */
async function seed(): Promise<void> {
  const rows: unknown[][] = [];
  for (let i = 0; i < 120; i += 1) {
    const actor = i % 2 === 0 ? 'staff-1' : 'staff-2';
    const action = i % 3 === 0 ? 'venue.pause' : 'login.succeeded';
    const entity = action === 'venue.pause' ? 'venue' : 'session';
    const minute = i < 6 ? 0 : i;
    rows.push([
      `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      BAR_PRAZA_VENUE_ID,
      'identity',
      'staff',
      actor,
      action,
      entity,
      `entity-${String(i)}`,
      JSON.stringify({ n: String(i) }),
      'hash',
      `req-${String(i)}`,
      new Date(Date.UTC(2026, 10, 20, 8, minute)),
    ]);
  }
  for (let i = 0; i < 5; i += 1) {
    rows.push([
      `99999999-0000-4000-8000-${String(i).padStart(12, '0')}`,
      'other-venue',
      'identity',
      'staff',
      'staff-9',
      'login.succeeded',
      'session',
      'x',
      '{}',
      null,
      null,
      new Date(Date.UTC(2026, 10, 21, 8, i)),
    ]);
  }
  await db.pool.query(
    'INSERT INTO audit_log (id, venue_id, service, actor_kind, actor_id, action, entity, entity_id, data, ip_hash, request_id, created_at) VALUES ?',
    [rows],
  );
}

const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('') };

beforeAll(async () => {
  mysql = await startMysql();
  db = await mysql.createDatabase({ migrationsDir: 'migrations' });
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  app = buildApp(
    'bp-ops',
    db.pool,
    createLogger('silent'),
    broker,
    auth,
    store,
    jobsSettings,
    approvalsSettings(),
    noSync,
  );
  ownerCookie = `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms: ['audit.view'] })}`;
  await seed();
});
afterAll(async () => {
  await jwks.close();
  await db.drop();
  await mysql.stop();
});

const get = (query = '', cookie = ownerCookie) => request(app).get(`/api/v1/audit-log${query}`).set('Cookie', cookie);

describe('GET /audit-log', () => {
  it('returns the newest 50 entries of the venue as the contract says', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expectMatchesOpenApi(res, 'ops', 'getAuditLog');
    expect(res.body.items).toHaveLength(50);
    expect(res.body.items[0]).toMatchObject({
      venue_id: BAR_PRAZA_VENUE_ID,
      service: 'identity',
      actor_kind: 'staff',
      request_id: 'req-119',
      data: { n: '119' },
      created_at: '2026-11-20T09:59:00.000Z',
    });
    expect(res.body.next_cursor).toEqual(expect.any(String));
  });

  it('never shows the ip hash or the rows of another venue', async () => {
    const res = await get('?limit=100');
    expect(JSON.stringify(res.body)).not.toContain('hash');
    expect(res.body.items.every((item: { venue_id: string }) => item.venue_id === BAR_PRAZA_VENUE_ID)).toBe(true);
  });

  it('walks every row once with next_cursor, newest first, also when rows share a created_at', async () => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await get(`?limit=40${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`);
      expect(res.status).toBe(200);
      ids.push(...res.body.items.map((item: { id: string }) => item.id));
      cursor = res.body.next_cursor;
    } while (cursor !== null);
    expect(ids).toHaveLength(120);
    expect(new Set(ids).size).toBe(120);
    expect(ids).toEqual([...ids].sort().reverse());
  });

  it('answers a last page with next_cursor null', async () => {
    const res = await get('?limit=100&from=2026-11-20T08:00:00.000Z');
    expect(res.body.items).toHaveLength(100);
    const last = await get(`?limit=100&cursor=${encodeURIComponent(res.body.next_cursor)}`);
    expect(last.body.items).toHaveLength(20);
    expect(last.body.next_cursor).toBeNull();
  });

  it('filters by actor, entity and action', async () => {
    const byActor = await get('?actor=staff-2&limit=100');
    expect(byActor.body.items).toHaveLength(60);
    const byEntity = await get('?entity=venue&limit=100');
    expect(byEntity.body.items.every((item: { entity: string }) => item.entity === 'venue')).toBe(true);
    expect(byEntity.body.items).toHaveLength(40);
    const byAction = await get('?action=venue.pause&actor=staff-1&limit=100');
    expect(byAction.body.items.every((item: { action: string }) => item.action === 'venue.pause')).toBe(true);
  });

  it('filters by from (included) and to (excluded)', async () => {
    const res = await get('?from=2026-11-20T09:50:00.000Z&to=2026-11-20T09:55:00.000Z&limit=100');
    expect(res.body.items.map((item: { created_at: string }) => item.created_at)).toEqual([
      '2026-11-20T09:54:00.000Z',
      '2026-11-20T09:53:00.000Z',
      '2026-11-20T09:52:00.000Z',
      '2026-11-20T09:51:00.000Z',
      '2026-11-20T09:50:00.000Z',
    ]);
  });

  it.each([
    ['limit above 100', '?limit=101'],
    ['limit 0', '?limit=0'],
    ['limit not a number', '?limit=ten'],
    ['from that is not a date', '?from=yesterday'],
    ['to that is not a date', '?to=tomorrow'],
    ['cursor that is not ours', '?cursor=not-a-cursor'],
    ['cursor with a bad date', `?cursor=${Buffer.from('yesterday|abc').toString('base64url')}`],
    ['a filter given twice', '?actor=a&actor=b'],
  ])('answers 400 validation_error for %s', async (_name, query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expectMatchesOpenApi(res, 'ops', 'getAuditLog');
  });

  it('answers 401 session_expired without a cookie, with a customer token or with an expired token', async () => {
    const none = await request(app).get('/api/v1/audit-log');
    expect(none.status).toBe(401);
    expect(none.body.error.code).toBe('session_expired');
    const customer = await get('', `bp_staff=${await jwks.signCustomerToken()}`);
    expect(customer.status).toBe(401);
    const expired = await get(
      '',
      `bp_staff=${await jwks.signStaffToken({ role: 'owner', perms: ['audit.view'], expiresInSeconds: -60 })}`,
    );
    expect(expired.status).toBe(401);
    expectMatchesOpenApi(expired, 'ops', 'getAuditLog');
  });

  it.each(['floor', 'kitchen'] as const)('answers 403 forbidden to %s, who has no audit.view', async (role) => {
    const cookie = `bp_staff=${await jwks.signStaffToken({ role, perms: ['orders.view', 'orders.take'] })}`;
    const res = await get('', cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
    expectMatchesOpenApi(res, 'ops', 'getAuditLog');
  });
});
