# CVG Gateway — Baseline Audit (Phase 0, repository truth)

Date (UTC): 2026-09-11. Inspector: automated modernization run. Commit base: `ec88a7a`.
Node: v24.20.0, npm 11.19.0. `npm install` + `npm run build` (tsc): PASS after install
(`tsc: not found` before install — node_modules was absent, no lockfile committed).

## 1. Current architecture (observed)

- Fastify API (`src/server.ts`): `POST /webhooks/evolution/*`, `POST /webhooks/chatwoot`,
  `GET /health|/ready|/stats|/dlq`, `POST /dlq/replay`. Global `@fastify/cors`
  (permissive default), `@fastify/formbody`, no body limit, no rate limit, no
  security headers, no admin auth on `/stats|/dlq|/dlq/replay`.
- Workers (`src/worker.ts`): BullMQ `Worker` per queue (`wa_inbound_process`,
  `cw_outbound_send`, optional `media_process`, `receipt_process`). `console.log`
  mixed with pino. No graceful shutdown (no SIGTERM/SIGINT handling).
- Services talk directly to Evolution (`EvolutionService`) and Chatwoot
  (`ChatwootService`) from processors — no provider abstraction, no router.
- Normalizer (`evolution.normalizer.ts`): handles `conversation`, `extendedTextMessage`,
  `imageMessage`, `audioMessage` only; everything else collapses to first message key
  (e.g. `videoMessage` becomes type `videoMessage`, `documentMessage` unhandled,
  no voice/ptt distinction, no reaction/location/contact/receipt mapping).
  Inbound processor then renders non-text as placeholder `[Media: <type>]` text —
  **media "support" is a placeholder, not real attachments on the inbound chat path**
  (media job exists but gated by `FEATURE_MEDIA=false` default).
- Outbound: text-only (`sendText`). No outbound media path at all.
- `pg.ts`: `ensureSchema()` DDL at API+worker startup (CREATE TABLE IF NOT EXISTS
  for 3 tables with shapes that DIVERGE from migrations — see drift table).
- `queue.service.ts`: `new Queue('media_process'|'receipt_process')` per enqueue
  (connection/queue leak), no centralized retry/backoff policy.
- `dedupe.service.ts`: Redis-only (`SET NX`), module-level `new Redis()` at import
  (crashes import when Redis down), no persistent fallback.
- `audit.service.ts`: queries reference columns (`last_attempt_at`, `updated_at` on
  `raw_events`) that migration 001 does NOT create → **runtime SQL errors on
  `failEvent`** against a migration-built DB. `payload_raw` stored full-fidelity and
  returned unredacted by `GET /dlq`.
- `dlq.service.ts` (`DITService`): `listItems` exposes raw payloads; `replay()` has
  `import { v4 as uuidv4 }` AFTER usage site (works due to hoisting of import, but
  fragile), no actor/auth, `force` bypasses the only guard, no replay-id returned
  from audit row, re-normalizes from raw (lossy).
- `receipt.processor.ts`: writes to `message_status_updates` + `message_out_mappings`
  but no monotonic guard (old receipt overwrites new), no Chatwoot reflection.
- `monitor.processor.ts`: stub (returns `{checked}` without checking anything).
- `storage.service.ts`: `path.join(dir, filename)` with caller-controlled filename
  (path traversal), no MIME/size policy, no SSRF concern handling, S3 unimplemented.
- `chatwoot.service.ts`: imports `form-data` which is NOT in package.json
  (undeclared dependency — works only by accident via transitive hoisting).
- `config.ts`: zod parsing but weak (URLs not validated, no ranges, secrets only
  required-present, `process.env` fallbacks scattered in routes, no TLS options,
  no admin/ops tokens, no media/retention/rate-limit knobs).
- Webhook auth: Evolution accepts `?apikey=` query (logged preview
  `received_preview: key.substring(0,5)` — **secret fragment in logs**) and compares
  with `WEBHOOK_SECRET_EVOLUTION || EVOLUTION_API_KEY` fallback confusion; failure
  audit row stores `expected_partial` (**expected secret fragment persisted**).
  Chatwoot accepts `?token=` query too. No HMAC/timestamp (documented as provider
  limitation — Evolution API authenticates outbound sends with apikey, gateway
  verifies shared secret; header-first policy adopted in hardening).
- Migrations 001–003 vs runtime DDL drift: `conversation_mappings` (001 has
  account_id/inbox nullable; DDL adds NOT NULL inbox, drops account_id),
  `message_mappings` (DDL lacks created_at), `media_assets` (DDL: SERIAL id,
  INTEGER size, no storage_driver/attempts/last_error/updated_at vs 003: UUID id,
  BIGINT size, full columns) → **two different schemas depending on bootstrap path**.
  No `schema_migrations` ledger; no runner (`src/scripts/migrate.ts` referenced by
  `npm run migrate` but FILE DOES NOT EXIST → `npm run migrate` is broken).
- No tests, no lint/format config, no CI, no lockfile, Dockerfile without lockfile
  (`npm install` mutable), runs `npm install --omit=dev` at runtime stage, no
  HEALTHCHECK, `USER node` present (good) but no read-only-fs/tmpfs guidance.
- Docs: rich Stage-1 specs + ops notes, but README still says "documentation-only,
  no implementation" (stale). Contracts JSON schemas exist (wa_inbound,
  cw_outbound, wa_receipt, instance_status) — good foundation for contract tests.

## 2. Evolution API surface actually used (no invention)

- `POST /message/sendText/:instance {number, text}` (outbound text).
- `POST /chat/getBase64FromMediaMessage/:instance {message:{key:{id}}, convertToMp4}`
  (inbound media download, base64 inline).
- Webhook inbound: `messages-upsert`-shaped payloads (`data.key{id,remoteJid,fromMe}`,
  `data.message{...}`, `data.pushName`, `data.messageTimestamp`, `instance/sender`).

## 3. Chatwoot surface actually used

- `GET /api/v1/accounts/:id/contacts/search?q=`, `POST .../contacts`,
  `GET .../conversations?inbox_id&contact_id&status`, `POST .../conversations`,
  `GET .../conversations/:id`, `POST .../conversations/:id/messages`
  (JSON + multipart `attachments[]`).

## 4. P0 findings (must fix first)

1. Unauthenticated `/stats`, `/dlq`, `/dlq/replay` exposing raw payloads.
2. Secret fragments in logs + persisted expected-secret fragment.
3. Query-string secrets accepted and preferred.
4. `failEvent` SQL references non-existent columns (latent 500 on every failure path).
5. Runtime DDL diverges from migrations (schema depends on boot path).
6. Missing `src/scripts/migrate.ts` (documented `npm run migrate` broken).
7. Undeclared `form-data` dependency.
8. Permissive global CORS on server-to-server gateway.
9. `rejectUnauthorized:false` unconditional for non-localhost DB URLs.
10. No body limits; unbounded JSON accepted on webhooks.
11. Redis-at-import (DedupeService) + Queue singletons created at import (boot fragility).
12. Inbound non-text = placeholder text (media gap); outbound media absent.
13. No idempotency persistence beyond expiring Redis keys.
14. No graceful shutdown; no startup schema/config verification.

## 5. Decision

Modernize incrementally behind new modules (`domain/`, `providers/`,
`security/`, `validation/`, `infrastructure/`) while keeping wire behavior
compatible (same endpoints/payloads), then cut processors/routes over. Additive
forward migrations only (004+). Evidence for every gate in
`docs/certification-report.md`; non-executed gates marked NOT VERIFIED.
