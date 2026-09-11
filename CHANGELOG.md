# Changelog

All notable changes to this project are documented here. Format follows Keep a Changelog.

## [2.1.0] — 2026-09-11 — Final closure (fail-closed reliability)

### Fixed (P0)

- Fail-open durable idempotency eliminated: `claimInbound`, intent create/claim,
  media/receipt claims and all critical persistence now THROW on DB failure —
  no external side effect without proven ownership (proven by
  `tests/integration/fail-closed.test.ts`, incl. zero-send processor proof).
- `claimInbound()` timestamp heuristic replaced with atomic
  `INSERT … ON CONFLICT DO NOTHING RETURNING` (50-way concurrency proof).
- BullMQ custom backoff was wired on Worker opts but v4 reads it from QUEUE opts —
  every Queue now carries `settings.backoffStrategy`; proven via BullMQ's own
  `Backoffs.calculate` (unit) and a live delayed-retry test (integration).
- Readiness no longer uses the fail-open dedupe helper: direct bounded Redis PING;
  `ready` = postgres + redis + schema + map + storage (when media enabled).
- IPv6/IPv4-mapped forms (`[::1]`, `::ffff:7f00:1`) bypassing the SSRF guard — fixed
  with bracket-stripping + mapped-address expansion (regression tests).
- `uploadAttachment` now sends `content_attributes[original_message_id]`, enabling
  media-path side-effect reconciliation.
- Inbound 404 branch posted to the dead conversation instead of the fresh one — fixed.
- npm test scripts shipped broken `INSTANCE_INBOX_MAP_JSON` shell escaping (map
  silently parsed to `{}`) — fixed with single-quoted JSON.

### Added

- Outbound intent crash-window closure: `claimed → sending → provider_accepted → sent`
  with `failed`/`uncertain` branches (migration 006), `classifySendError`
  (not-sent vs maybe-sent), honest `UNCERTAIN` state (metric + log + DB + runbook),
  `reconcile` CLI (dry-run default, `--fix`), outbox recovery for stranded
  `received` events, `retention-cleanup` (FK-safe, `--apply --yes`).
- Advisory-lock serialization for inbound create + conversation resolution paths.
- Chatwoot side-effect reconciliation via `findMessageByOriginalId` on retry/replay.
- `pingRedis` (bounded, with throwaway-client override), media/receipt QueueEvents,
  `MEDIA_WORKER_CONCURRENCY`, production boot guards (tokens, Redis, faults).
- MIME hardening: executable-signature rejection (MZ/ELF/Mach-O), strict `%PDF`.
- Integration harness (real PG + in-process Evolution/Chatwoot mocks, graceful skip),
  crash-injection suite (`GATEWAY_FAULTS`), staging E2E runner with evidence dir,
  memory-budget load profile (10×25 MB in ~220 ms, rssΔ≈200 MB).
- CI: integration job (migrate + build + live suites + load) and container job
  (non-root/healthcheck asserts, fail-closed boot, API+worker SIGTERM runs).

## [2.0.0] — 2026-09-11 — Triple-AAA modernization

### Added

- Provider boundary: `WhatsAppProvider` contract, `EvolutionApiProvider`, `ProviderRouter`
  (single-provider runtime, multi-provider-ready; no failover).
- Canonical message/event model (`CanonicalMessage`, `EventEnvelope`, state machines).
- Full Evolution webhook coverage: text/image/audio/voice/video/document/reaction/
  location/contact/receipts/unknown — typed, never crash.
- Outbound media (image/audio/voice/video/document) via provider `sendMedia` family.
- Persistent idempotency (PostgreSQL) + outbound intents + reconciliation.
- Real DLQ lifecycle with exhausted-retry transition, audited replay + replay IDs.
- Security: header-first webhook auth, role-based ops auth (`OPS_TOKENS_JSON`),
  redaction everywhere, rate limits, body caps, security headers, no CORS,
  explicit DB/Redis TLS, SSRF + traversal + MIME guards.
- Migrations 004 (corrective) + 005 (idempotency/outbox), deterministic runner,
  `npm run migrate` / `verify-schema`, startup fail-fast (no runtime DDL).
- Observability: structured pino logs, Prometheus `/metrics`, OTel-compatible spans,
  `/health` vs `/ready` semantics, graceful shutdown (API + workers).
- Test pyramid foundation: 60 tests (unit/contract/security/migration), executable
  locally and in CI. Machine-readable `certification/gates.yaml`.
- Hardened multi-stage Dockerfile (`npm ci`, non-root, healthcheck), compose stack,
  GitHub Actions CI + supply chain (audit, gitleaks, SBOM).
- Docs: README rewrite, architecture, 7 ADRs, runbook, capabilities, SLOs,
  deployment, observability, privacy/retention, provider extension guide.

### Fixed (P0)

- Unauthenticated `/stats`, `/dlq`, `/dlq/replay` exposing raw payloads → role auth, no payloads.
- Secret fragments in logs + persisted expected-secret fragment → eliminated + tested.
- `failEvent` SQL referencing non-existent columns → migration 004 adds them.
- Runtime DDL schema drift vs migrations → migrations authoritative, DDL disabled.
- Missing `src/scripts/migrate.ts` (`npm run migrate` broken) → implemented.
- Undeclared `form-data` dependency → declared.
- Permissive CORS, unconditional `rejectUnauthorized:false`, unbounded bodies → hardened.
- Inbound non-text placeholder `[Media: …]` → real media pipeline; outbound media added.
- Redis-only expiring idempotency → PostgreSQL durable layer.

### Changed

- `FEATURE_MEDIA` / `FEATURE_RECEIPTS` default to true (first-class v2 capabilities).
- `GET /health` is liveness-only; dependency checks moved to `/ready`.
- DLQ list no longer returns `payload_raw`; replay requires justification note.

## [1.0.0] — Stage 1/2 legacy

- Spec-only Stage 1 contracts + initial MVP implementation (webhooks, BullMQ
  workers, Chatwoot/Evolution services, migrations 001–003, ops notes).
