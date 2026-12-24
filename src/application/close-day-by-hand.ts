import { createAudit, withTransaction, type DbPool, type Outbox } from '@barpraza/service-kit';
import { lastClosableDate } from '../domain/business-date.js';
import type { JobRun } from '../infrastructure/jobs-store.js';
import type { Actor } from './approvals.js';
import { closeBusinessDay } from './close-business-day.js';

export interface CloseDayDeps {
  outbox: Pick<Outbox, 'enqueue'>;
  venueId: string;
  now: () => Date;
}

/** Audits who asked for it, then closes the last business day that is over, as the nightly job does. */
export async function closeDayByHand(
  pool: DbPool,
  { outbox, venueId, now }: CloseDayDeps,
  actor: Actor,
): Promise<JobRun> {
  const date = lastClosableDate(now());
  await withTransaction(pool, (tx) =>
    createAudit(outbox as Outbox)(tx, {
      actor_kind: 'staff',
      actor_id: actor.id,
      action: 'business_day.close_requested',
      entity: 'business_day',
      entity_id: date,
      data: {},
      request_id: actor.requestId,
    }),
  );
  return closeBusinessDay(pool, outbox, venueId, date);
}
