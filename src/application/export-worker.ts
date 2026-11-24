import { randomUUID } from 'node:crypto';
import { AppError, type DbPool } from '@barpraza/service-kit';
import { toCsv } from '../domain/csv.js';
import { insertExport, setExportStatus } from '../infrastructure/exports-store.js';
import type { ObjectStore } from '../ports/object-store.js';

export const URL_SECONDS = 900;

export interface ExportRequest {
  venue_id: string;
  kind: string;
  requested_by: string;
  rows: string[][];
}

/**
 * Writes the CSV of an export request to the bucket as `<venue>/<kind>/<id>.csv`, records it in ops.exports
 * and returns its id and a signed URL valid 15 minutes. A failed upload marks the export failed.
 */
export async function runExport(pool: DbPool, store: ObjectStore, request: ExportRequest) {
  const id = randomUUID();
  const key = `${request.venue_id}/${request.kind}/${id}.csv`;
  await insertExport(pool, {
    id,
    venue_id: request.venue_id,
    kind: request.kind,
    s3_key: key,
    requested_by: request.requested_by,
  });
  try {
    await store.put(key, toCsv(request.rows), 'text/csv; charset=utf-8');
  } catch {
    await setExportStatus(pool, id, 'failed', null);
    throw new AppError('internal', 'Export failed');
  }
  const expiresAt = new Date(Date.now() + URL_SECONDS * 1000);
  await setExportStatus(pool, id, 'ready', expiresAt);
  return {
    id,
    kind: request.kind,
    status: 'ready' as const,
    url: await store.signedGetUrl(key, URL_SECONDS),
    expires_at: expiresAt.toISOString(),
  };
}
