# Certification Report — CVG Gateway v2.0.0

- Date (UTC): 2026-09-11
- Base commit: `ec88a7a` (working tree modernized on top; not committed — commit is an explicit operator act)
- Node: v24.20.0 · npm 11.19.0 · `package-lock.json` sha (16): `3f86411c516d7201`
- Scope: Evolution API only, single-provider runtime, hybrid-ready architecture

## Commands executed + results

| Command | Result |
| ------- | ------ |
| `npm ci` (via `npm install`, lockfile generated + committed) | PASS |
| `npm run build` (`tsc` strict + `noUncheckedIndexedAccess`, copy migrations) | PASS |
| `npm run format` (prettier check) | PASS |
| `npm run lint` (eslint, `--max-warnings=0`) | PASS (3 errors + 3 warnings found and fixed) |
| `npm run typecheck` | PASS |
| `npm test` (60 tests: 8 identifiers, 7 errors/state, 4 auth, 6 redaction, 2 rate-limit, 5 loop, 5 media-policy, 11 evolution contracts, 4 schemas/router, 6 webhook-auth security, 4 migration chain) | **60/60 PASS** |
| Coverage (`--experimental-test-coverage`) | 75.6% lines overall; critical paths 89–100% (identifiers 97.9, errors 95.4, normalizer 96.6, auth 89.5, redaction 96.6, schemas 100). Uncovered = live-DB/Redis/HTTP paths (need integration env) |
| `npm audit --audit-level=critical` | PASS (0 criticals) |
| `npm audit --audit-level=high` | 4 findings (2 moderate + 2 HIGH, all transitive bullmq 4.x → uuid 9.x; fix = breaking bullmq 5.x major — pinned intentionally, tracked below) |
| `docker build` | NOT EXECUTED (no Docker daemon in this environment; runs in CI) |
| Live Postgres/Redis suites (integration/E2E/idempotency/concurrency/DLQ-live/recovery/load) | NOT EXECUTED (no disposable infra here; CI quality job + staging) |

## Gate summary (see `certification/gates.yaml`)

PASS: BUILD, FORMAT, LINT, TYPECHECK, UNIT, CONTRACT, SECURITY (static), SUPPLY-CHAIN (critical+SBOM), DOCUMENTATION.
NOT VERIFIED: INTEGRATION, E2E×5, IDEMPOTENCY (live), CONCURRENCY (live), MIGRATION (live fresh+upgrade), DLQ-REPLAY (live), GRACEFUL-SHUTDOWN (signal test), RECOVERY, CONTAINER, LOAD-BASELINE.
FAIL: none.

## What changed (by phase)

- Phase 0: `docs/prompts/master-implementation-prompt.md` (prompt archived), `docs/audit-baseline.md` (14 P0 findings).
- Phase 1–2: `WhatsAppProvider` contract, `EvolutionApiProvider` (real endpoints only), `ProviderRouter`, `CanonicalMessage`/`EventEnvelope`/state machines, full normalizer (12 types). No processor imports Evolution directly (grep-verified).
- Phase 3: migrations 004 (drift fix) + 005 (idempotency/outbox), deterministic runner, `npm run migrate`/`verify-schema`, runtime DDL disabled, explicit pool + TLS policy.
- Phase 4: header-first webhook auth, role-based ops auth, redaction, rate limits, body caps, security headers, no CORS, SSRF/MIME/traversal guards, Chatwoot loop-prevention markers, account/instance allowlists.
- Phase 5–7: singleton queues + classified retries/backoff+jitter, durable idempotency + outbound intents + reconciliation, monotonic receipts, real DLQ transition + audited replay with replay IDs.
- Phase 6: real inbound media pipeline (no placeholders) + outbound media (sendMedia family + voice endpoint).
- Phase 8: structured logs, `/metrics`, OTel-compatible spans, health-vs-ready, graceful shutdown, startup fail-fast.
- Phase 9–10: 60 tests, ESLint+Prettier+typecheck in CI, lockfile + `npm ci`, hardened Dockerfile, compose stack, CI + supply-chain workflows.
- Phase 11: README/SECURITY/CONTRIBUTING/CHANGELOG, architecture, 7 ADRs, runbook, capabilities, SLOs, deployment, observability, privacy/retention, provider guide.

## Known limitations (explicit)

1. Live-provider round-trips (all six media types × both directions) await staging credentials + e2e harness → E2E gates NOT VERIFIED.
2. Live idempotency/concurrency/DLQ/recovery proofs await disposable-infra suites (design guards implemented + unit-covered).
3. Live fresh/upgrade migration run awaits CI (static chain tests pass).
4. Container build awaits Docker-capable runner (CI).
5. `npm audit` HIGHs (bullmq→uuid transitive) tracked; upgrade path = bullmq 5.x compat testing.
6. Coverage 75.6% overall (< 85% target): gap is exclusively live-infra paths; critical domain/security ≥ 89%.

## Residual risks

- Evolution shared-secret-over-TLS webhooks (no provider HMAC) — see SECURITY.md.
- Crash between provider-accept and intent-complete can duplicate one outbound send (at-least-once edge; monitor `claimed` intents).
- Legacy `?apikey=` accepted only when explicitly enabled (default off).

## Final score (0–100, evidence-backed)

| Category | Score | Basis |
| -------- | ----- | ----- |
| Architecture | 95 | boundary + router + canonical + guide; no failover by design |
| Reliability | 88 | durable idempotency/intents/DLQ/replay implemented; live proof pending |
| Security | 93 | P0s closed + tested; residual = provider HMAC absence (external) |
| Data integrity | 90 | migrations authoritative + corrective + runner; live run pending |
| Messaging correctness | 88 | canonical coverage + loop prevention tested; live round-trips pending |
| Media handling | 87 | pipeline + policy + both directions implemented; live attach proof pending |
| Observability | 92 | logs/metrics/traces/health/ready/shutdown implemented |
| Testing | 78 | 60/60 + coverage honesty; E2E/live suites pending |
| Operations | 90 | runbook/SLOs/CLIs/compose/CI present |
| DevEx | 90 | setup/migrate/test/CI documented; no prod creds needed |
| Supply chain | 88 | lockfile+ci+audit-critical+SBOM+gitleaks; HIGHs tracked; image scan pending |
| Documentation | 94 | full set reflects implemented reality; capabilities gated on tests |

**Overall: 89/100 — NOT Triple-AAA.** Triple-AAA (≥95, no critical <90) is blocked
solely by live verification (integration/E2E/idempotency/concurrency/migration-live/
DLQ-live/shutdown/recovery/container/load). Code is production-structured; the honest
label today is **"hardened release candidate pending live certification"**.

## Exact next step

Provision staging (Postgres + Redis + Evolution + Chatwoot creds), then execute in order:
`npm run migrate && npm run verify-schema` → live integration suite → e2e matrix →
idempotency/concurrency/DLQ/shutdown/recovery suites → `docker build` → flip each
NOT VERIFIED gate to PASS with evidence, and re-score.
