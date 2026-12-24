# bp-ops

The Bar Praza ops service. It holds the platform tables (audit log, exports, feature flags, jobs, share links); so far it has the health contract, the outbox and inbox, the idempotency keys table and the audit log. Express 5 on `@barpraza/service-kit`, MySQL 8.4 (database `ops`), RabbitMQ. Node 22, ESM, pnpm.

## Routes

| Route                   | Answer                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| `GET /healthz`          | `200 {status:'ok'}` while the process is up.                                                 |
| `GET /api/health-check` | Same as `/healthz`, used by the legacy Docker HEALTHCHECK.                                   |
| `GET /readyz`           | `200 {status:'ok'}`, or `503 {status:'unavailable'}` when MySQL or RabbitMQ does not answer. |

| `GET /api/v1/audit-log` | Staff with `audit.view`: the venue's audit rows, newest first, filtered by `actor`, `entity`, `action`, `from` and `to`, with a `cursor` and at most 100 rows per page. |

| Route                                  | Answer                                                                                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/feature-flags`            | Any signed-in staff: `{items:[{key, enabled}]}` of the venue, `Cache-Control: private, max-age=60`.                                            |
| `PATCH /api/v1/feature-flags/{key}`    | Staff with `settings.manage`: `{enabled}` turns a flag on or off and writes it in the audit log.                                               |
| `GET /api/v1/jobs`                     | Staff with `settings.manage`: the five nightly jobs with their time, the state of the last run and when it was. Never the reason of a failure. |
| `POST /api/v1/jobs/close-business-day` | Staff with `settings.manage`: closes the last day whose 06:00 has passed and writes who asked for it in the audit log.                         |
| `POST /api/v1/ops/exports`             | A service with scope `exports.write` sends the CSV rows; ops writes the CSV to the `bp-exports` bucket and returns a 15 min signed URL.        |
| `GET /api/v1/ops/exports/{id}`         | Staff with `reports.view`: the export of their venue with a new signed URL (null unless ready).                                                |
| `POST /api/v1/share-links`             | Staff with `stock.manage`: creates a link and returns the token once; only its SHA-256 hash is stored. Default life 24 h.                      |
| `GET /api/v1/share-links/{token}`      | Public: `{kind, ref_id}`, 404 for an unknown token, 410 `link_expired` after `expires_at`.                                                     |

The contract is `openapi/ops.yaml` in `@barpraza/contracts`.

## Audit log

The queue `ops.events` is bound to `audit.#`, `staff.signed_in` and `device.revoked` (`src/consumers/audit.ts`). Each message becomes one row of `audit_log`, with the message id as row id, so a repeated message adds nothing. Services write entries with `createAudit` from service-kit; see `docs/audit-log.md` in bp-platform. The route needs `JWKS_URL` and `JWT_ISSUER` to verify the access token.

With `RETENTION=on`, once a day `src/application/retention.ts` deletes the entries older than 12 months.

## Taps without network

`POST /api/v1/sync` replays the status taps that a console kept while it had no network, for staff with `console.status`. Each tap has its own id and is applied once, in order, through `POST /internal/orders/{id}/status` of bp-ordering (scope `orders.status`). A tap that the order refuses is a `conflict` and changes nothing. When ordering does not answer, that tap and the ones after it answer `retry`. `sync_ops` keeps them 30 days. Money never goes through here: payments need the network.

## Jobs

`POST /internal/jobs/close-business-day` needs a service token with the `jobs.run` scope and refuses any request with a cookie (403). It is not routed by the gateway; the `scheduler` container of bp-platform calls it at 06:00 Europe/Madrid. Without `business_date` it closes the day before today in Madrid. The primary key (name, run_key) lets only one runner claim a date: a second call for a done date returns the same run, a call while another runner works on it gets 409 `job_running`, and a failed date can run again. The run turns done in the same transaction that writes `business_day.closed` to the outbox, and the outbox relay publishes it. `VENUE_ID` is the venue the event names.

`POST /internal/job-runs` (scope `jobs.run`) saves how a nightly job of another service went. The scheduler calls it after each one. There is one row per job and Madrid day; a second report replaces the first. The times of `src/application/schedule.ts` are those of `scheduler/crontab` in bp-platform.

## Tables

`migrations/0001_init.sql` creates `outbox` and `inbox`; `0002_idempotency_keys.sql` creates `idempotency_keys`, used by `idempotent()` from service-kit; `0003_audit_log.sql` creates `audit_log`; `0004` to `0006` create `feature_flags`, `exports` and `share_links`; `0007_jobs.sql` creates `jobs`, one row per (name, run_key). Every migration has a script in `migrations/down`. `pnpm migrate up` runs them; `ops-migrate` in bp-platform does it before the service starts.

## Object storage

Exports go through the `ObjectStore` port (`src/ports/object-store.ts`); `src/infrastructure/s3-object-store.ts` talks to SeaweedFS with `PROVIDER_S3=mock`. It reads `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT` (host written into signed URLs), `S3_BUCKET`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`. The share-link token never reaches logs: service-kit hides it in the request URL.

## Run

In bp-platform: `docker compose --profile core up -d ops`. Registry, secrets and tests work as in bp-service-template: `sh scripts/docker-test.sh "pnpm test:ci"` runs the gate in Docker (coverage 98%).

## CI

`.github/workflows/ci.yml` calls the shared `service-ci.yml` of bp-platform. It needs the repo secret `BP_READ_TOKEN`.
