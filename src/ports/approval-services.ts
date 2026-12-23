export type CompReason = 'regular_customer' | 'long_wait' | 'bar_error' | 'staff';

export type CompInput =
  | { kind: 'lines'; lines: { line_id: string; qty: number }[]; reason: CompReason }
  | { kind: 'percent'; percent: number; reason: CompReason }
  | { kind: 'amount'; amount_cents: number; reason: CompReason };

export type ApprovalInput =
  { action: 'cancel'; order_id: string; reason: string } | { action: 'comp'; order_id: string; comp: CompInput };

export interface Person {
  id: string;
  name: string;
}

export interface Order {
  venueId: string;
  number: string;
  status: string;
  lines: { id: string; name: string }[];
}

export type PinCheck =
  | { result: 'ok' }
  | { result: 'no_pin' }
  | { result: 'wrong_pin'; attemptsLeft: number | null }
  | { result: 'locked'; lockedUntil: string | null };

/** What bp-identity, bp-ordering and bp-payments do for an approval. Each call throws ServiceUnavailable when it cannot be asked. */
export interface ApprovalServices {
  /** The active people whose role has the permission. */
  listPeopleWith(permission: string): Promise<Person[]>;
  /** The result of the PIN, or null when there is no active person with this id. */
  checkPin(staffId: string, pin: string): Promise<PinCheck | null>;
  findOrder(orderId: string): Promise<Order | null>;
  /** Runs the action in the name of the approver. Returns the code of the refusal, or null when it is done. */
  run(input: ApprovalInput, approver: Person, venueId: string, idempotencyKey: string): Promise<string | null>;
}

/** Another service could not be asked. */
export class ServiceUnavailable extends Error {}
