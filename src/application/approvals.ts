import { randomUUID } from 'node:crypto';
import { AppError, createAudit, withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import { approvalDetail } from '../domain/approval-detail.js';
import {
  expireApprovals,
  findApproval,
  finishApproval,
  insertApproval,
  listPendingApprovals,
  moveApproval,
  type ApprovalRow,
} from '../infrastructure/approvals-store.js';
import { type ApprovalInput, type ApprovalServices, type Person } from '../ports/approval-services.js';

const LIFE_MS = 10 * 60_000;
const PERMISSIONS = { cancel: 'orders.cancel', comp: 'payments.comp' };

/** A refusal the client must see: its HTTP status, a code and optional details inside the error object. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export type Decision = { decision: 'approve'; approver_id: string; pin: string } | { decision: 'reject' };

/** The staff member behind a request. */
export interface Actor extends Person {
  venueId: string;
  requestId: string;
}

export interface ApprovalsDeps {
  pool: DbPool;
  outbox: Outbox;
  services: ApprovalServices;
  now: () => Date;
}

const toBody = (row: ApprovalRow) => ({
  id: row.id,
  action: row.action,
  order_id: row.order_id,
  order_number: row.order_number,
  detail: row.detail,
  status: row.status,
  requested_by_name: row.requested_by_name,
  decided_by_name: row.decided_by_name,
  created_at: row.created_at.toISOString(),
  expires_at: row.expires_at.toISOString(),
});

/** Ordering cancels an order only from these states. A ticket of the staff is open, and its lines are voided one by one. */
const CANCELLABLE = ['new', 'preparing', 'ready'];

const refusedByOrder = (code: string) =>
  new Refusal(409, 'action_refused', 'The order does not allow it now', { details: { code } });

const alreadyDecided = () => new Refusal(409, 'already_decided', 'Someone already decided this request');

/** Requests to cancel or comp an order that a person with the permission approves with their PIN. */
export function createApprovals({ pool, outbox, services, now }: ApprovalsDeps) {
  const audit = createAudit(outbox);

  async function read(venueId: string, id: string): Promise<ApprovalRow> {
    const row = await findApproval(pool, venueId, id);
    if (!row) throw new AppError('not_found', 'Approval not found');
    return row;
  }

  /** Writes the decision and its audit entry together. */
  async function finish(
    row: ApprovalRow,
    status: 'approved' | 'rejected' | 'failed',
    decidedBy: Person,
    actor: Actor,
    details: Record<string, string> = {},
  ): Promise<void> {
    await withTransaction(pool, async (tx) => {
      await finishApproval(tx, row.id, status, decidedBy, now());
      await audit(tx, {
        actor_kind: 'staff',
        actor_id: decidedBy.id,
        action: `approval.${status}`,
        entity: 'order',
        entity_id: row.order_id,
        data: {
          approval_id: row.id,
          action: row.action,
          detail: row.detail,
          requested_by: row.requested_by_name,
          decided_by: decidedBy.name,
          ...details,
        },
        request_id: actor.requestId,
      });
    });
  }

  /** Finds the approver and checks their PIN. */
  async function checkApprover(row: ApprovalRow, approverId: string, pin: string): Promise<Person> {
    const people = await services.listPeopleWith(PERMISSIONS[row.action]);
    const approver = people.find(({ id }) => id === approverId);
    const check = approver ? await services.checkPin(approver.id, pin) : null;
    if (!approver || !check) throw new Refusal(403, 'not_allowed_to_approve', 'This person cannot approve it');
    if (check.result === 'no_pin') throw new Refusal(409, 'pin_not_set', 'This person has no PIN');
    if (check.result === 'locked') {
      throw new Refusal(423, 'locked', 'Too many wrong PINs', { locked_until: check.lockedUntil });
    }
    if (check.result === 'wrong_pin') {
      throw new Refusal(401, 'wrong_pin', 'Wrong PIN', { attempts_left: check.attemptsLeft });
    }
    return approver;
  }

  async function approve(row: ApprovalRow, approverId: string, pin: string, actor: Actor): Promise<void> {
    const approver = await checkApprover(row, approverId, pin);
    if (!(await moveApproval(pool, row.id, 'pending', 'running'))) throw alreadyDecided();
    let refusal: string | null;
    try {
      refusal = await services.run(row.payload, approver, row.venue_id, row.id);
    } catch (error) {
      await moveApproval(pool, row.id, 'running', 'pending');
      throw error;
    }
    if (refusal === null) {
      await finish(row, 'approved', approver, actor);
      return;
    }
    await finish(row, 'failed', approver, actor, { refusal });
    throw refusedByOrder(refusal);
  }

  return {
    async list(venueId: string) {
      await expireApprovals(pool, now());
      return (await listPendingApprovals(pool, venueId)).map(toBody);
    },

    /** Saves the request and says who can approve it. */
    async request(input: ApprovalInput, actor: Actor) {
      const [order, approvers] = await Promise.all([
        services.findOrder(input.order_id),
        services.listPeopleWith(PERMISSIONS[input.action]),
      ]);
      if (order?.venueId !== actor.venueId) throw new AppError('not_found', 'Order not found');
      if (input.action === 'cancel' && !CANCELLABLE.includes(order.status)) throw refusedByOrder('invalid_transition');
      const id = randomUUID();
      const createdAt = now();
      await expireApprovals(pool, createdAt);
      const saved = await insertApproval(pool, {
        id,
        venueId: actor.venueId,
        input,
        orderNumber: order.number,
        detail: approvalDetail(input, order),
        requestedBy: actor,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + LIFE_MS),
      });
      if (!saved) throw new Refusal(409, 'already_requested', 'This already waits for an approval');
      return { approval: toBody(await read(actor.venueId, id)), approvers };
    },

    async decide(id: string, decision: Decision, actor: Actor) {
      await expireApprovals(pool, now());
      const row = await read(actor.venueId, id);
      if (row.status === 'expired') throw new Refusal(410, 'approval_expired', 'The request expired');
      if (row.status !== 'pending') throw alreadyDecided();
      if (decision.decision === 'approve') {
        await approve(row, decision.approver_id, decision.pin, actor);
      } else {
        if (!(await moveApproval(pool, id, 'pending', 'rejected'))) throw alreadyDecided();
        await finish(row, 'rejected', actor, actor);
      }
      return toBody(await read(actor.venueId, id));
    },
  };
}

export type Approvals = ReturnType<typeof createApprovals>;
