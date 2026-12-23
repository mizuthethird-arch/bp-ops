import { z } from 'zod';
import { ServiceUnavailable, type ApprovalServices } from '../ports/approval-services.js';

const TIMEOUT_MS = 3000;

const peopleSchema = z.object({ staff: z.array(z.object({ id: z.string(), name: z.string() })) });

const pinCheckSchema = z.discriminatedUnion('result', [
  z.object({ result: z.literal('ok') }),
  z.object({ result: z.literal('no_pin') }),
  z
    .object({ result: z.literal('wrong_pin'), attempts_left: z.number().nullable() })
    .transform((body) => ({ result: body.result, attemptsLeft: body.attempts_left })),
  z
    .object({ result: z.literal('locked'), locked_until: z.string().nullable() })
    .transform((body) => ({ result: body.result, lockedUntil: body.locked_until })),
]);

const orderSchema = z
  .object({
    venue_id: z.string(),
    number: z.string(),
    status: z.string(),
    items: z.array(z.object({ id: z.string(), name: z.string() })),
  })
  .transform((order) => ({
    venueId: order.venue_id,
    number: order.number,
    status: order.status,
    lines: order.items,
  }));

const refusalSchema = z.object({ error: z.object({ code: z.string() }) });

export interface ApprovalServicesOptions {
  identityUrl: string;
  orderingUrl: string;
  paymentsUrl: string;
  getServiceToken: (scope: string) => Promise<string>;
}

interface Call {
  scope: string;
  url: string;
  body?: object;
  idempotencyKey?: string;
}

/** Asks the other services over HTTP with a service token. */
export function createApprovalServices(options: ApprovalServicesOptions): ApprovalServices {
  /** Calls a service and reads its answer. A 4xx reaches `read`; anything it cannot read means unavailable. */
  async function call<T>({ scope, url, body, idempotencyKey }: Call, read: (res: Response) => Promise<T>): Promise<T> {
    try {
      const response = await fetch(url, {
        ...(body && { method: 'POST', body: JSON.stringify(body) }),
        headers: {
          authorization: `Bearer ${await options.getServiceToken(scope)}`,
          'content-type': 'application/json',
          ...(idempotencyKey && { 'idempotency-key': idempotencyKey }),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return await read(response);
    } catch (error) {
      throw new ServiceUnavailable('Another service cannot be asked now', { cause: error });
    }
  }

  return {
    listPeopleWith: (permission) =>
      call(
        { scope: 'staff.read', url: `${options.identityUrl}/internal/staff?permission=${permission}` },
        async (response) => peopleSchema.parse(await bodyOf(response)).staff.map(({ id, name }) => ({ id, name })),
      ),

    checkPin: (staffId, pin) =>
      call(
        {
          scope: 'staff.pin',
          url: `${options.identityUrl}/internal/staff/${encodeURIComponent(staffId)}/pin-check`,
          body: { pin },
        },
        async (response) => (response.status === 404 ? null : pinCheckSchema.parse(await bodyOf(response))),
      ),

    findOrder: (orderId) =>
      call(
        { scope: 'orders.total', url: `${options.orderingUrl}/internal/orders/${orderId}/total` },
        async (response) => (response.status === 404 ? null : orderSchema.parse(await bodyOf(response))),
      ),

    run(input, approver, venueId, idempotencyKey) {
      const actor = { venue_id: venueId, staff_id: approver.id, staff_name: approver.name };
      const order = `/internal/orders/${input.order_id}`;
      const request =
        input.action === 'cancel'
          ? {
              scope: 'orders.cancel',
              url: `${options.orderingUrl}${order}/cancel`,
              body: { ...actor, reason: input.reason },
            }
          : {
              scope: 'payments.comp',
              url: `${options.paymentsUrl}${order}/comps`,
              body: { ...actor, comp: input.comp },
            };
      return call({ ...request, idempotencyKey }, async (response) => {
        if (response.ok) return null;
        if (![404, 409, 422].includes(response.status)) return failed(response);
        return refusalSchema.parse(await response.json()).error.code;
      });
    },
  };
}

function failed(response: Response): never {
  throw new Error(`the service answered ${String(response.status)}`);
}

async function bodyOf(response: Response): Promise<unknown> {
  return response.ok ? response.json() : failed(response);
}
