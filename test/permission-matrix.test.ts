import { createAuth, createLogger, type Broker } from '@barpraza/service-kit';
import {
  checkPermissionMatrix,
  permissionCases,
  routesMissingFromContract,
  startTestJwks,
  type TestJwks,
} from '@barpraza/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { approvalsSettings, noSync } from './approvals-settings.js';
import { jobsSettings } from './jobs-settings.js';
import type { ObjectStore } from '../src/ports/object-store.js';

let jwks: TestJwks;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  jwks = await startTestJwks();
  const auth = createAuth({ jwksUrl: `${jwks.url}/jwks`, issuer: jwks.issuer });
  const broker = { channel: () => Promise.resolve({ close: () => Promise.resolve() }) } as unknown as Broker;
  const store: ObjectStore = { put: () => Promise.resolve(), signedGetUrl: () => Promise.resolve('') };
  app = buildApp(
    'bp-ops',
    {} as never,
    createLogger('silent'),
    broker,
    auth,
    store,
    jobsSettings,
    approvalsSettings(),
    noSync,
  );
});
afterAll(() => jwks.close());

describe('permission matrix generated from ops.yaml', () => {
  it('covers every built route that is not public', () => {
    expect(new Set(permissionCases('ops').map((c) => `${c.method} ${c.url}`)).size).toBe(15);
  });

  it('refuses every caller the contract does not allow', async () => {
    expect(await checkPermissionMatrix(app, 'ops', jwks)).toEqual([]);
  });

  it('registers no route the contract does not declare', () => {
    expect(routesMissingFromContract(app, 'ops')).toEqual([]);
  });
});
