# Security Policy

## Reporting

Report suspected vulnerabilities privately to the repository maintainers.
Do not open public issues with exploit details. Include: affected endpoint/version,
reproduction steps, and impact assessment. Expect an initial triage response within
5 business days.

## Authentication boundaries

| Surface | Policy |
| ------- | ------ |
| `POST /webhooks/evolution/*` | Shared secret via **headers** (`x-cvg-webhook-secret`, `x-api-key`, `apikey`, `Authorization: Bearer`). Legacy `?apikey=` accepted **only** with `ALLOW_LEGACY_QUERY_SECRET=true` (migration aid, audited, deprecated; must be false in production). |
| `POST /webhooks/chatwoot` | Same header-first policy (`?token=` legacy-gated identically). Account allowlist enforced (`ALLOWED_ACCOUNT_IDS`). |
| `GET /health`, `GET /ready` | No auth (liveness/readiness only, minimal info). |
| `GET /metrics`, `GET /stats` | Bearer token with role `ops-reader` or higher. Fail-closed when `OPS_TOKENS_JSON` is empty. |
| `GET /dlq` | Role `operator` or higher. Lists diagnostic summaries only — **never raw payloads**. |
| `POST /dlq/replay` | Role `operator`; `force=true` requires `admin` **plus** a justification note (min 3 chars). Every replay writes `replay_audit` with actor. |

Roles rank `health-reader < ops-reader < operator < admin` (see `src/security/auth.ts`).

## Secret handling

- Secrets live in environment / secret injection (never committed; `.env.example`
  holds placeholders only). Production boot refuses placeholder secrets.
- Secrets are compared in constant time. **No secret previews, fragments, or
  expected values in logs, metrics, error responses, or audit rows** (regression-tested).
- `redactObject()` scrubs secrets + PII (phone/content) from logs; forensic stores
  keep controlled data behind authenticated access only.
- PostgreSQL TLS: `DB_SSL_MODE=require` + `DB_SSL_CA_PATH` in production;
  `rejectUnauthorized:false` is never unconditional (explicit opt-in with warning).
- Redis TLS via `rediss://` URLs.

## Abuse protection

- Per-IP rate limits on webhooks (generous burst for provider retries) and
  stricter limits on admin endpoints; `TRUST_PROXY` gates `X-Forwarded-For` use.
- Explicit JSON body cap (`BODY_LIMIT_BYTES`, default 1 MiB); security headers
  (`nosniff`, `DENY`, `no-referrer`) on all responses; no global CORS
  (server-to-server gateway).

## Media security

MIME allowlist + magic-byte sniffing (mismatch rejected), size caps, download/upload
timeouts, redirect bounds, SSRF guard (private-network destinations blocked incl. DNS
rebinding check), SHA-256, sanitized internal storage keys (no path traversal),
orphan-temp cleanup. See `src/infrastructure/media-store.ts`.

## Supply chain

- Committed `package-lock.json`, deterministic `npm ci` in CI and images.
- CI: `npm audit --audit-level=critical`, gitleaks secret scan, CycloneDX SBOM artifact.
- Known residual: 2 HIGH transitive findings via bullmq 4.x → uuid 9.x; fixing needs
  the breaking bullmq 5.x major (tracked, see certification report). No criticals.

## Residual risks (accepted, documented)

1. Evolution API has no signed-webhook (HMAC) mechanism: authentication is a shared
   secret over TLS. Rotate secrets regularly; terminate TLS at a trusted proxy.
2. Legacy `?apikey=` senders during migration (only when explicitly enabled).
3. Outbound sends are at-least-once at the provider edge: intents + reconciliation
   minimize duplicates, but a crash between provider-accept and intent-complete can
   still duplicate — monitor `outbound_intents` stuck in `claimed`.
