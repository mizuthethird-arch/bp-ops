import type { DbPool } from '@barpraza/service-kit';
import { deleteSyncOps, findSyncOp, insertSyncOp } from '../infrastructure/sync-store.js';
import type { MoveOrder } from '../ports/order-moves.js';
import type { Actor } from './approvals.js';

const KEEP_MS = 30 * 24 * 3_600_000;

export interface SyncOp {
  id: string;
  kind: 'order_status';
  order_id: string;
  to: 'preparing' | 'ready' | 'collected';
  tapped_at: string;
}

export interface SyncOpResult {
  id: string;
  result: 'applied' | 'conflict' | 'retry';
  status: string | null;
}

export type Sync = (ops: SyncOp[], actor: Actor) => Promise<SyncOpResult[]>;

/**
 * Replays the taps of a console that was without network, in order and each one once. A tap that the order refuses
 * is a conflict and changes nothing. When ordering does not answer, that tap and the rest are left to try again.
 */
export function createSync(deps: { pool: DbPool; moveOrder: MoveOrder; now: () => Date }): Sync {
  const { pool, moveOrder, now } = deps;

  async function apply(op: SyncOp, actor: Actor): Promise<SyncOpResult> {
    const { id, kind, order_id, to } = op;
    const known = await findSyncOp(pool, actor.venueId, id);
    if (known !== null) return { id, ...known };
    const { venueId, id: staffId, name: staffName } = actor;
    const moved = await moveOrder({ venueId, staffId, staffName, orderId: order_id, to });
    if (moved === null) return { id, result: 'retry', status: null };
    const { status } = moved;
    const result = moved.isApplied ? 'applied' : 'conflict';
    await insertSyncOp(pool, {
      id,
      venue_id: venueId,
      staff_id: staffId,
      kind,
      order_id,
      to_status: to,
      tapped_at: new Date(op.tapped_at),
      result,
      status,
      created_at: now(),
    });
    return { id, result, status };
  }

  return async (ops, actor) => {
    await deleteSyncOps(pool, new Date(now().getTime() - KEEP_MS));
    const results: SyncOpResult[] = [];
    for (const op of ops) {
      const isStopped = results.at(-1)?.result === 'retry';
      results.push(isStopped ? { id: op.id, result: 'retry', status: null } : await apply(op, actor));
    }
    return results;
  };
}
