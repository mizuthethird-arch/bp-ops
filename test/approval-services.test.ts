import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApprovalServices } from '../src/infrastructure/approval-services.js';
import { ServiceUnavailable, type ApprovalServices } from '../src/ports/approval-services.js';

const ORDER_ID = randomUUID();
const OWNER = { id: 'staff-owner', name: 'Xoán Rial' };

interface Seen {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: string;
}

let server: Server;
let services: ApprovalServices;
let seen: Seen;
let answer: { status: number; body?: unknown };

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      seen = { method: req.method, url: req.url, headers: req.headers, body };
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  services = createApprovalServices({
    identityUrl: `${url}/identity`,
    orderingUrl: `${url}/ordering`,
    paymentsUrl: `${url}/payments`,
    getServiceToken: (scope) => Promise.resolve(`token-${scope}`),
  });
});
beforeEach(() => {
  answer = { status: 200 };
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

describe('the staff', () => {
  it('asks identity for the active people with the permission', async () => {
    answer.body = { staff: [{ ...OWNER, is_active: true }] };
    expect(await services.listPeopleWith('orders.cancel')).toEqual([OWNER]);
    expect(seen.url).toBe('/identity/internal/staff?permission=orders.cancel');
    expect(seen.headers.authorization).toBe('Bearer token-staff.read');
  });

  it.each([
    [{ result: 'ok', attempts_left: null, locked_until: null }, { result: 'ok' }],
    [{ result: 'no_pin', attempts_left: null, locked_until: null }, { result: 'no_pin' }],
    [
      { result: 'wrong_pin', attempts_left: 4, locked_until: null },
      { result: 'wrong_pin', attemptsLeft: 4 },
    ],
    [
      { result: 'locked', attempts_left: null, locked_until: 'x' },
      { result: 'locked', lockedUntil: 'x' },
    ],
  ])('reads the PIN check %j', async (body, expected) => {
    answer.body = body;
    expect(await services.checkPin(OWNER.id, '4821')).toEqual(expected);
    expect(seen).toMatchObject({ method: 'POST', url: '/identity/internal/staff/staff-owner/pin-check' });
    expect(JSON.parse(seen.body)).toEqual({ pin: '4821' });
  });

  it('knows no person behind a 404', async () => {
    answer.status = 404;
    expect(await services.checkPin(OWNER.id, '4821')).toBeNull();
  });
});

describe('the order', () => {
  it('reads its venue, number, status and lines', async () => {
    answer.body = { venue_id: 'v1', number: '43', status: 'new', items: [{ id: 'l1', name: 'Pulpo', qty: 1 }] };
    expect(await services.findOrder(ORDER_ID)).toEqual({
      venueId: 'v1',
      number: '43',
      status: 'new',
      lines: [{ id: 'l1', name: 'Pulpo' }],
    });
    expect(seen.url).toBe(`/ordering/internal/orders/${ORDER_ID}/total`);
    expect(seen.headers.authorization).toBe('Bearer token-orders.total');
  });

  it('is null when ordering does not know it', async () => {
    answer.status = 404;
    expect(await services.findOrder(ORDER_ID)).toBeNull();
  });
});

describe('running the action', () => {
  const cancel = { action: 'cancel' as const, order_id: ORDER_ID, reason: 'Cocina saturada' };
  const comp = {
    action: 'comp' as const,
    order_id: ORDER_ID,
    comp: { kind: 'percent' as const, percent: 10, reason: 'staff' as const },
  };

  it('cancels in ordering', async () => {
    answer.status = 204;
    expect(await services.run(cancel, OWNER, 'v1', 'key-1')).toBeNull();
    expect(seen).toMatchObject({ method: 'POST', url: `/ordering/internal/orders/${ORDER_ID}/cancel` });
    expect(seen.headers).toMatchObject({ authorization: 'Bearer token-orders.cancel', 'idempotency-key': 'key-1' });
    expect(JSON.parse(seen.body)).toEqual({
      venue_id: 'v1',
      staff_id: 'staff-owner',
      staff_name: 'Xoán Rial',
      reason: 'Cocina saturada',
    });
  });

  it('comps in payments', async () => {
    answer = { status: 201, body: {} };
    expect(await services.run(comp, OWNER, 'v1', 'key-1')).toBeNull();
    expect(seen.url).toBe(`/payments/internal/orders/${ORDER_ID}/comps`);
    expect(seen.headers).toMatchObject({ authorization: 'Bearer token-payments.comp', 'idempotency-key': 'key-1' });
    expect(JSON.parse(seen.body)).toMatchObject({ comp: comp.comp });
  });

  it.each([404, 409, 422])('gives the code of a refusal with %i', async (status) => {
    answer = { status, body: { error: { code: 'invalid_transition', message: 'No' } } };
    expect(await services.run(cancel, OWNER, 'v1', 'key-1')).toBe('invalid_transition');
  });

  it.each([400, 401, 403, 500, 503])('is unavailable after a %i', async (status) => {
    answer = { status, body: { error: { code: 'x', message: 'No' } } };
    await expect(services.run(cancel, OWNER, 'v1', 'key-1')).rejects.toBeInstanceOf(ServiceUnavailable);
  });
});

describe('a service that cannot be asked', () => {
  it.each([
    ['an error', { status: 500 }],
    ['an answer it cannot read', { status: 200, body: { people: [] } }],
  ])('is unavailable after %s', async (_name, broken) => {
    answer = broken;
    await expect(services.listPeopleWith('orders.cancel')).rejects.toBeInstanceOf(ServiceUnavailable);
    await expect(services.checkPin('x', '1234')).rejects.toBeInstanceOf(ServiceUnavailable);
    await expect(services.findOrder(ORDER_ID)).rejects.toBeInstanceOf(ServiceUnavailable);
  });
});
