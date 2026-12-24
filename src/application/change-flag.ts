import { createAudit, withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import { lockFlag, updateFlag, type FeatureFlag } from '../infrastructure/flags-store.js';
import type { Actor } from './approvals.js';

export interface ChangeFlagDeps {
  pool: DbPool;
  outbox: Pick<Outbox, 'enqueue'>;
  now: () => Date;
}

/** Turns a flag of the actor's venue on or off and audits it. Null when the venue has no such flag. */
export function changeFlag(
  { pool, outbox, now }: ChangeFlagDeps,
  { key, enabled }: FeatureFlag,
  actor: Actor,
): Promise<FeatureFlag | null> {
  return withTransaction(pool, async (tx) => {
    const flag = await lockFlag(tx, actor.venueId, key);
    if (flag === null || flag.enabled === enabled) return flag;
    await updateFlag(tx, actor.venueId, { key: flag.key, enabled }, actor.id, now());
    await createAudit(outbox as Outbox)(tx, {
      actor_kind: 'staff',
      actor_id: actor.id,
      action: 'feature_flag.changed',
      entity: 'feature_flag',
      entity_id: flag.key,
      data: { enabled: String(enabled) },
      request_id: actor.requestId,
    });
    return { key: flag.key, enabled };
  });
}
