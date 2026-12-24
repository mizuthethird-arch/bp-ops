export interface OrderMove {
  venueId: string;
  staffId: string;
  staffName: string;
  orderId: string;
  to: string;
}

/** What ordering did: status is the one the order has now, null when unknown. Null when ordering did not answer. */
export type MoveOrder = (move: OrderMove) => Promise<{ isApplied: boolean; status: string | null } | null>;
