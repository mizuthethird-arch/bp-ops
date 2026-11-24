import { readFileSync } from 'node:fs';
import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import { startTestJwks, type TestJwks } from '@barpraza/testing';
import request from 'supertest';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { jobsSettings } from './jobs-settings.js';
import type { ObjectStore } from '../src/ports/object-store.js';

type Spec = { paths: Record<string, Record<string, { 'x-access': string; 'x-skeleton'?: boolean }>> };

const spec = parse(readFileSync('node_modules/@barpraza/contracts/openapi/ops.yaml', 'utf8')) as Spec;
const staffRoutes = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods)
    .filter(([, operation]) => operation['x-access'].startsWith('admin:') && operation['x-skeleton'] !== true)
    .map(([method, operation]) => ({ method, path, permission: operation['x-access'].slice('admin:'.length) })),
);

let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
  const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('') };
  app = buildApp('bp-ops', {} as never, createLogger('silent'), broker, auth, store, jobsSettings);
});
afterAll(() => jwks.close());

describe('permission matrix of the staff routes in ops.yaml', () => {
  it('lists the audit log, the export status and the share-link creation', () => {
    expect(staffRoutes.map((route) => `${route.method} ${route.path} ${route.permission}`).sort()).toEqual([
      'get /audit-log audit.view',
      'get /ops/exports/{id} reports.view',
      'post /share-links stock.manage',
    ]);
  });

  it.each(staffRoutes)('$method $path answers 403 to staff without $permission', async ({ method, path }) => {
    const cookie = `bp_staff=${await jwks.signStaffToken({ role: 'floor', perms: ['orders.take'] })}`;
    const url = `/api/v1${path.replace('{id}', 'x')}`;
    const res = await request(app)[method as 'get' | 'post'](url).set('Cookie', cookie);
    expect(res.status).toBe(403);
  });
});
