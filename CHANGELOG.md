# Changelog

All notable changes to this project are documented here. Format follows Keep a Changelog.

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
