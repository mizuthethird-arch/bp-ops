import { createOutbox } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { JobsSettings } from '../src/http/jobs.js';

export const jobsSettings: JobsSettings = {
  outbox: createOutbox({ producer: 'ops', venueId: BAR_PRAZA_VENUE_ID }),
  venueId: BAR_PRAZA_VENUE_ID,
  now: () => new Date(),
};
