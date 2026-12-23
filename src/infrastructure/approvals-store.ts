import type { DbPool } from '@barpraza/service-kit';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { ApprovalInput, Person } from '../ports/approval-services.js';

type Db = DbPool | PoolConnection;

export type ApprovalStatus = 'pending' | 'running' | 'approved' | 'rejected' | 'failed' | 'expired';

export interface NewApproval {
  id: string;
  venueId: string;
  input: ApprovalInput;
  orderNumber: string;
  detail: string;
  requestedBy: Person;
  createdAt: Date;
  expiresAt: Date;
}

export interface ApprovalRow {
  id: string;
  venue_id: string;
  action: 'cancel' | 'comp';
  order_id: string;
  order_number: string;
  detail: string;
  payload: ApprovalInput;
  status: ApprovalStatus;
  requested_by_name: string;
  decided_by_name: string | null;
  created_at: Date;
  expires_at: Date;
}

const isDuplicate = (error: unknown) => (error as { code?: unknown }).code === 'ER_DUP_ENTRY';

/** Saves a request. Returns false when the same action on the order already waits. */
export async function insertApproval(db: Db, approval: NewApproval): Promise<boolean> {
  const { input, requestedBy } = approval;
  try {
    await db.query(
      `INSERT INTO approvals (id, venue_id, action, order_id, order_number, detail, payload,
         requested_by, requested_by_name, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        approval.id,
        approval.venueId,
        input.action,
        input.order_id,
        approval.orderNumber,
        approval.detail,
        JSON.stringify(input),
        requestedBy.id,
        requestedBy.name,
        approval.createdAt,
        approval.expiresAt,
      ],
    );
    return true;
  } catch (error) {
    if (isDuplicate(error)) return false;
    throw error;
  }
}

/** Marks the open requests that ran out of time. */
export async function expireApprovals(db: Db, now: Date): Promise<void> {
  await db.query("UPDATE approvals SET status = 'expired' WHERE status IN ('pending', 'running') AND expires_at <= ?", [
    now,
  ]);
}

export async function findApproval(db: Db, venueId: string, id: string): Promise<ApprovalRow | undefined> {
  const [rows] = await db.query<RowDataPacket[]>('SELECT * FROM approvals WHERE id = ? AND venue_id = ?', [
    id,
    venueId,
  ]);
  return rows[0] as ApprovalRow | undefined;
}

export async function listPendingApprovals(db: Db, venueId: string): Promise<ApprovalRow[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT * FROM approvals WHERE venue_id = ? AND status = 'pending' ORDER BY created_at, id",
    [venueId],
  );
  return rows as ApprovalRow[];
}

/** Moves a request from one status to the next. Returns false when someone moved it first. */
export async function moveApproval(db: Db, id: string, from: ApprovalStatus, to: ApprovalStatus): Promise<boolean> {
  const [result] = await db.query<ResultSetHeader>('UPDATE approvals SET status = ? WHERE id = ? AND status = ?', [
    to,
    id,
    from,
  ]);
  return result.affectedRows > 0;
}

export async function finishApproval(
  db: Db,
  id: string,
  status: 'approved' | 'rejected' | 'failed',
  decidedBy: Person,
  at: Date,
): Promise<void> {
  await db.query('UPDATE approvals SET status = ?, decided_by = ?, decided_by_name = ?, decided_at = ? WHERE id = ?', [
    status,
    decidedBy.id,
    decidedBy.name,
    at,
    id,
  ]);
}
