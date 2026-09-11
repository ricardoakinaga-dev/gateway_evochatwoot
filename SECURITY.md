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

MIME allowlist + magic-byte sniffing (mismatch rejected) + executable-signature
rejection (MZ/ELF/Mach-O, any declaration) + strict `%PDF` requirement for declared
PDFs, size caps (HTTP body + pre-decode base64 guard + post-decode cap),
download/upload timeouts, redirect bounds, SSRF guard (private-network destinations
blocked for literal AND resolved IPs, incl. bracketed IPv6 + `::ffff:`-mapped forms;
DNS-rebinding bounded by redirect/size/time caps, not pinning — see runbook),
SHA-256, sanitized internal storage keys (no path traversal), orphan-temp cleanup.
See `src/infrastructure/media-store.ts`.

## Supply chain

- Committed `package-lock.json`, deterministic `npm ci` in CI and images.
- CI: `npm audit --audit-level=critical`, gitleaks secret scan, CycloneDX SBOM artifact.
- Known residuals (pinned intentionally, no criticals):
  - HIGH fastify ≤5.12.0 (installed 4.29.1): GHSA-mrq3-vjjr-p77c (sendWebStream
    memory DoS — we never use sendWebStream; JSON webhooks only),
    GHSA-jx2c-rxcm-jvmq (Content-Type tab bypass — mitigated: all webhook bodies
    go through Zod `safeParse`, never Fastify schema validation),
    GHSA-444r-cwp2-x5xf (X-Forwarded-Proto/Host spoofing — mitigated unless
    `TRUST_PROXY=true` behind an untrusted proxy; deploy behind a trusted proxy),
    GHSA-w2qp-rph6-63g4 (schema coercion bypass — not applicable: no Fastify
    schema validation in use). Fix = fastify v5 major (breaking: v5 server +
    plugin majors); upgrade plan: compat branch + full integration suite + live
    verification before any production cutover.
  - HIGH find-my-way ≤9.6.0 (installed 8.2.2 via fastify): GHSA-c96f-x56v-gq3h
    (HTTP/2 DDoS — not exploitable: we serve HTTP/1.1 only, no HTTP/2 listener).
  - MODERATE uuid <11.1.1 (installed 9.0.1 via bullmq 4.18.3): GHSA-w5hq-g745-h8pq
    (buffer bounds in v3/v5/v6 with caller buf — not exploitable: bullmq uses
    random v4 only). Fix = bullmq 5.x major (breaking Worker/Queue APIs).

## Ops auth storage (§45)

`OPS_TOKENS_JSON` (`{"<token>":"role"}`): constant-time comparison, roles validated
against the fixed set (unknown roles dropped), tokens never logged (redaction +
no-token-in-error-paths), minimum 8-char webhook secrets enforced by config schema.
Fail-closed: empty map → every privileged endpoint 403s; production boot REFUSES to
start without tokens. Rotate on personnel changes; prefer distinct tokens per
operator (actor attribution in `replay_audit`).

## Residual risks (accepted, documented)

1. Evolution API has no signed-webhook (HMAC) mechanism: authentication is a shared
   secret over TLS. Rotate secrets regularly; terminate TLS at a trusted proxy.
2. Legacy `?apikey=` senders during migration (only when explicitly enabled).
3. Outbound sends are at-least-once at the provider edge: the crash window is now
   represented honestly (`sending`/`provider_accepted` → `uncertain`, never blind
   resend) — monitor `gateway_outbound_uncertain_total` + `outbound_intents`
   in `uncertain` and follow the runbook procedure.
