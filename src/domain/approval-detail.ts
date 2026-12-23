import type { ApprovalInput, CompInput, CompReason, Order } from '../ports/approval-services.js';

const REASONS: Record<CompReason, string> = {
  regular_customer: 'Cliente habitual',
  long_wait: 'Espera larga',
  bar_error: 'Error del bar',
  staff: 'Personal',
};

const MAX_LENGTH = 600;

function whatIsComped(comp: CompInput, order: Order): string {
  if (comp.kind === 'percent') return `${String(comp.percent)} % del total`;
  if (comp.kind === 'amount') return `${(comp.amount_cents / 100).toFixed(2).replace('.', ',')} €`;
  return comp.lines
    .map((line) => `${String(line.qty)}× ${order.lines.find(({ id }) => id === line.line_id)?.name ?? 'Línea'}`)
    .join(', ');
}

/** What the approver reads: the reason of a cancel, or what is comped and why. */
export function approvalDetail(input: ApprovalInput, order: Order): string {
  if (input.action === 'cancel') return input.reason;
  return `${whatIsComped(input.comp, order)} · ${REASONS[input.comp.reason]}`.slice(0, MAX_LENGTH);
}
