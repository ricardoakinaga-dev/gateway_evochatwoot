# CVG Messaging Gateway (Evolution API ⇄ Chatwoot)

Production-grade bidirectional messaging gateway connecting **Evolution API (WhatsApp)**
and **Chatwoot**. Single-provider runtime (Evolution API) on a hybrid-ready,
multi-provider-capable architecture.

## What it does

- Receives WhatsApp messages via Evolution API webhooks → creates contacts,
  conversations and messages in Chatwoot (text inline, media as attachments).
- Receives Chatwoot agent/user outbound messages → sends via Evolution API to WhatsApp.
- Tracks delivery/read receipts, dead-letters terminal failures, supports audited replay.
- Durable event store (PostgreSQL), at-least-once queues (BullMQ/Redis), persistent
  idempotency, structured logs/metrics/traces.

## Supported media / types

| Capability | Inbound | Outbound | Notes |
| ---------- | ------- | -------- | ----- |
| Text | yes | yes | |
| Image | yes | yes | inbound via media pipeline → Chatwoot attachment |
| Audio | yes | yes | |
| Voice note (PTT) | yes | yes | outbound via dedicated audio endpoint |
| Video | yes | yes | |
| Document | yes | yes | PDF + allowlisted types |
| Reply/quote | yes | yes | quoted id propagated |
| Reaction | typed/ignored | no | audited, not DLQ'd |
| Location / contact | typed | no | audited, delivery under certification |
| Receipts (sent/delivered/read/failed) | yes | n/a | monotonic, idempotent |
| Voice calls | **out of scope** | **out of scope** | see § Non-goals |
| Video calls | **out of scope** | **out of scope** | see § Non-goals |
| Evolution Go provider | **not implemented** | — | extension guide only |

Only capabilities proven by automated tests are marked "yes" (see `docs/capabilities.md`).

## Architecture

```text
WhatsApp → Evolution API → EvolutionApiProvider → ProviderRouter
  → Canonical Events → (Security | Idempotency | Audit) → BullMQ
  → inbound / media / receipt workers → Chatwoot
Chatwoot → gateway → outbound intent → BullMQ → ProviderRouter
  → EvolutionApiProvider → WhatsApp
```

- **Current provider:** Evolution API only (`src/providers/evolution-api/`).
- **Hybrid-ready:** new transports implement `WhatsAppProvider`
  (`src/providers/contracts.ts`) and register in `ProviderRouter` — no core rewrite.
  Guide: `docs/provider-extension-guide.md`. No automatic failover (unsafe by design).
- Full diagrams/sequences: `docs/architecture.md`. Decisions: `docs/adr/`.

## Local setup

```bash
cp .env.example .env   # fill placeholders; never commit .env
docker compose up -d postgres redis
npm ci
npm run migrate        # ordered, transactional migrations (sole schema authority)
npm run dev:api        # Fastify API on $PORT
npm run dev:worker     # BullMQ workers (separate process)
```

Or everything at once: `docker compose up --build api worker`.

Onboarding needs no production credentials (mocks/fixtures under `tests/`).

## Configuration

Strongly-typed Zod config (`src/config.ts`); all access flows through it
(no `process.env` scattered). Key variables — see `.env.example` for the full list:

- `DATABASE_URL`, `REDIS_URL` (+ `DB_POOL_MAX`, `DB_SSL_MODE`, `DB_SSL_CA_PATH`)
- `EVOLUTION_BASE_URL`, `EVOLUTION_API_KEY`, `WEBHOOK_SECRET_EVOLUTION`
- `CHATWOOT_BASE_URL`, `CHATWOOT_ACCOUNT_ID`, `CHATWOOT_API_TOKEN`, `WEBHOOK_SECRET_CHATWOOT`
- `INSTANCE_INBOX_MAP_JSON` (`{"instance":"inboxId"}`), `ALLOWED_ACCOUNT_IDS`
- `OPS_TOKENS_JSON` (`{"<token>":"admin|operator|ops-reader|health-reader"}`) — **required** for ops endpoints (production refuses to boot without it)
- `ALLOW_LEGACY_QUERY_SECRET` (default false; legacy `?apikey=` migration only)
- `FEATURE_MEDIA` / `FEATURE_RECEIPTS` (default true), `INSTANCE_MONITOR` (opt-in)
- `MEDIA_MAX_BYTES`, `MEDIA_ALLOWED_MIME`, `MEDIA_WORKER_CONCURRENCY` (default 2), `BODY_LIMIT_BYTES`
- `EXPECTED_SCHEMA_VERSION` (fail-fast, current 6), `ALLOW_RUNTIME_DDL` (never true in prod)
- `RETENTION_RAW_DAYS` / `RETENTION_MEDIA_DAYS` / `RETENTION_DLQ_DAYS` (enforced by `retention-cleanup`)

Production refuses placeholder secrets and `ALLOW_RUNTIME_DDL=true`.

## Migrations

```bash
npm run migrate         # apply pending (transactional per file, ledgered)
npm run verify-schema   # fail-fast version check (API/workers run it at boot)
node dist/scripts/maintenance.js verify-schema
```

Migrations in `src/db/migrations/` are the **sole schema authority**; runtime DDL
is disabled (`ERR_RUNTIME_DDL_DISABLED`).

## API / worker startup

- API: `npm run start:api` (validates tokens → schema → Redis → map → listens; SIGTERM drains ≤15s).
- Worker: `npm run start:worker` (verifies schema → starts queue workers; SIGTERM ≤25s).
- Maintenance: `npm run maintenance -- <dlq-summary|reconcile [--fix]|retention-cleanup [--dry-run|--apply --yes]|cleanup-media-temp [dir]|verify-schema>`.
- Reconciler: `npm run reconcile` (dry-run) — stale intents, stranded events, outbox recovery (see runbook).

## Health / readiness

- `GET /health` — liveness only (process alive; safe for orchestrators).
- `GET /ready` — readiness (PostgreSQL + **Redis PING** + schema version + instance map + storage when media enabled). Evolution/Chatwoot outages do NOT fail readiness.
- `GET /metrics` (Prometheus, ops-reader+), `GET /stats?window=24` (ops-reader+).
- `GET /dlq`, `POST /dlq/replay` (operator+; `force=true` requires admin + note).

Webhooks: `POST /webhooks/evolution/*`, `POST /webhooks/chatwoot` (header secrets,
rate-limited, body-capped, validated).

## Testing

```bash
npm test               # unit + contract + security + migration (no infra needed)
npm run test:unit / test:contract / test:security / test:migration
npm run test:load      # memory-budget profile (10×25MB, ~220ms, rssΔ≈200MB)

# Live suites (need PG + Redis — see docker-compose.test.yml):
docker compose -f docker-compose.test.yml up -d
TEST_DATABASE_URL=postgresql://gateway:password@localhost:5433/gateway \
TEST_REDIS_URL=redis://localhost:6380 \
npm run test:integration   # atomicity, duplicates, crash windows, outages, DLQ, restarts, migration-live, shutdown
npm run test:e2e-staging -- --case=ALL   # staging with real creds (human checkpoints)
```

Suites without infra skip gracefully; skipped-live gates stay NOT_VERIFIED
(see `certification/gates.yaml` — zero fake passes).

## Deployment

`docs/deployment.md` (+ `docs/runbook.md` for incidents, `docs/slos.md` for objectives).
Topology: 1+ stateless API, 1+ workers, managed PostgreSQL/Redis, filesystem media
(S3/MinIO via `StorageDriver` contract in the future).

## Recovery basics

Every failure lands in an observable terminal state (`raw_events.status`,
`dlq_events`, `replay_audit`). Start from `correlation_id` → raw event → job
attempts → side effects → DLQ → replay (see `docs/runbook.md` § incident debugging).

## Out of scope (explicit)

Voice/video calls, WebRTC/SIP/RTP/STUN/TURN, Evolution Go implementation,
automatic provider failover, admin UI, unrelated AI features.

## Docs index

- `docs/architecture.md`, `docs/adr/`, `docs/runbook.md`, `docs/capabilities.md`
- `docs/deployment.md`, `docs/observability.md`, `docs/slos.md`
- `docs/privacy-retention.md`, `docs/provider-extension-guide.md`
- `docs/audit-baseline.md` (Phase-0 truth capture), `docs/certification-report.md`
- `certification/gates.yaml` (machine-readable gate matrix)
