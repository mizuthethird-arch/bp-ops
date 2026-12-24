import { z } from 'zod';
import type { MoveOrder } from '../ports/order-moves.js';

const TIMEOUT_MS = 3000;
const REFUSALS = [404, 409, 422];

const movedSchema = z.object({ status: z.string() });
const refusedSchema = z.object({ error: z.object({ details: z.object({ status: z.string() }).optional() }) });

/** Moves an order in bp-ordering in the name of the person who tapped. */
export function createOrderMoves(options: {
  orderingUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}): MoveOrder {
  return async ({ venueId, staffId, staffName, orderId, to }) => {
    try {
      const response = await fetch(`${options.orderingUrl}/internal/orders/${encodeURIComponent(orderId)}/status`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await options.getServiceToken('orders.status')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ venue_id: venueId, staff_id: staffId, staff_name: staffName, to }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return { isApplied: true, status: movedSchema.parse(await response.json()).status };
      if (!REFUSALS.includes(response.status)) return null;
      const { details } = refusedSchema.parse(await response.json()).error;
      return { isApplied: false, status: details?.status ?? null };
    } catch {
      return null;
    }
  };
}
