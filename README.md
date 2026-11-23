# bp-ops

The Bar Praza ops service. It holds the platform tables (audit log, exports, feature flags, jobs, share links); so far it has the health contract, the outbox and inbox, the idempotency keys table and the audit log. Express 5 on `@barpraza/service-kit`, MySQL 8.4 (database `ops`), RabbitMQ. Node 22, ESM, pnpm.

## Routes

| Route                   | Answer                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| `GET /healthz`          | `200 {status:'ok'}` while the process is up.                                                 |
| `GET /api/health-check` | Same as `/healthz`, used by the legacy Docker HEALTHCHECK.                                   |
| `GET /readyz`           | `200 {status:'ok'}`, or `503 {status:'unavailable'}` when MySQL or RabbitMQ does not answer. |

| `GET /api/v1/audit-log` | Staff with `audit.view`: the venue's audit rows, newest first, filtered by `actor`, `entity`, `action`, `from` and `to`, with a `cursor` and at most 100 rows per page. |

The contract is `openapi/ops.yaml` in `@barpraza/contracts`.

## Audit log

The queue `ops.events` is bound to `audit.#`, `staff.signed_in` and `device.revoked` (`src/consumers/audit.ts`). Each message becomes one row of `audit_log`, with the message id as row id, so a repeated message adds nothing. Services write entries with `createAudit` from service-kit; see `docs/audit-log.md` in bp-platform. The route needs `JWKS_URL` and `JWT_ISSUER` to verify the access token.

## Tables

`migrations/0001_init.sql` creates `outbox` and `inbox`; `0002_idempotency_keys.sql` creates `idempotency_keys`, used by `idempotent()` from service-kit; `0003_audit_log.sql` creates `audit_log`. Every migration has a script in `migrations/down`. `pnpm migrate up` runs them; `ops-migrate` in bp-platform does it before the service starts.

## Run

In bp-platform: `docker compose --profile core up -d ops`. Registry, secrets and tests work as in bp-service-template: `sh scripts/docker-test.sh "pnpm test:ci"` runs the gate in Docker (coverage 98%).

## CI

`.github/workflows/ci.yml` calls the shared `service-ci.yml` of bp-platform. It needs the repo secret `BP_READ_TOKEN`.
