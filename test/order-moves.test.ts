import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createOrderMoves } from '../src/infrastructure/order-moves.js';

const MOVE = { venueId: 'v1', staffId: 's1', staffName: 'Uxía', orderId: 'a/b', to: 'ready' };

let server: Server;
let url: string;
let seen: string;
let answer: { status: number; body: string };

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      seen = `${String(req.method)} ${String(req.url)} ${String(req.headers.authorization)} ${body}`;
      res.writeHead(answer.status).end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

const move = (orderingUrl = url) =>
  createOrderMoves({ orderingUrl, getServiceToken: (scope) => Promise.resolve(scope) })(MOVE);

it('moves the order in the name of the person who tapped', async () => {
  answer = { status: 200, body: '{"status":"ready"}' };
  expect(await move()).toEqual({ isApplied: true, status: 'ready' });
  expect(seen).toBe(
    'POST /internal/orders/a%2Fb/status Bearer orders.status {"venue_id":"v1","staff_id":"s1","staff_name":"Uxía","to":"ready"}',
  );
});

it('tells the status of an order that cannot move, when it is known', async () => {
  answer = { status: 409, body: '{"error":{"code":"invalid_transition","details":{"status":"cancelled"}}}' };
  expect(await move()).toEqual({ isApplied: false, status: 'cancelled' });
  answer = { status: 404, body: '{"error":{"code":"not_found"}}' };
  expect(await move()).toEqual({ isApplied: false, status: null });
});

it('answers null when ordering cannot be asked', async () => {
  answer = { status: 503, body: '' };
  expect(await move()).toBeNull();
  answer = { status: 200, body: 'not json' };
  expect(await move()).toBeNull();
  expect(await move('http://127.0.0.1:1')).toBeNull();
});
