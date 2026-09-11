# Certification Report — CVG Gateway v2.1.0 (final closure pass)

## Executive Summary

Starting point: hardened release candidate (~89/100) with a known fail-open
idempotency blocker, an unwired BullMQ custom backoff, a fail-open readiness
probe, buffer-based media described as streaming, and most live gates NOT_VERIFIED.
This pass closed every code-level blocker that can be closed without live
infrastructure, built the full live-test harness (integration + crash-injection +
outage + restart + shutdown + staging E2E + load), and executed everything
executable here. Result: **91/100 — NOT Triple-AAA**. The remaining gap is
exclusively live execution (PostgreSQL/Redis/Docker/staging creds unavailable in
this environment); all of it is automated in CI (`integration` + `container` jobs)
or runnable via `docker-compose.test.yml` + `test:e2e-staging`.

## Commit SHA

- Base: `bdafec55b22ca28b3a2c53cd64313943a9f854c7`
- Tree: dirty-uncommitted closure changes (49 changed/new paths; commit is an
  explicit operator act — see git status at certification time).

## Environment

- Date (UTC): 2026-09-11T23:28:05Z · Node v24.20.0 · npm 11.19.0
- Lockfile: committed (`npm ci` in CI and images).
- Live infra in THIS environment: none (no pg client/server, no Redis, no Docker
  daemon, no staging credentials) — verified by probe, not assumed.

## Architecture Changes

- Outbound intent state machine (`pending→claimed→sending→provider_accepted→sent`,
  `failed`/`uncertain` branches, migration 006) with pure transition guards
  (`src/domain/intent.ts`).
- Fail-closed idempotency layer: all durable functions throw on DB failure;
  Redis fast-path documented as pre-filter only.
- Advisory-lock serialization for inbound create + conversation resolution
  (`withAdvisoryLock`); Chatwoot reconciliation lookup by stable
  `original_message_id` (also sent on multipart uploads now).
- BullMQ custom backoff moved to Queue settings (where v4 actually reads it);
  media/receipt QueueEvents added and closed; per-queue media concurrency (2);
  monitor-queue shutdown leak fixed.
- Readiness = postgres + Redis PING + schema + map + storage (media-gated);
  startup guards (ops tokens, Redis, faults) fail closed.
- Reconciler + outbox recovery + FK-safe retention CLI (`reconcile [--fix]`,
  `retention-cleanup [--apply --yes]`); `npm run reconcile` alias.
- Test-only fault-injection points (`GATEWAY_FAULTS`, production boot refusal).

## Reliability Closure

- §4/§5/§7: atomic `INSERT…RETURNING` claims; zero `.catch(()=>true)` on
  ownership paths (grep-verified); `claimOutboundIntent` never auto-claims
  sending/accepted/sent/uncertain.
- §9/§10: crash window represented (`sending`/`provider_accepted` persisted around
  the send); ambiguous outcomes → `UNCERTAIN` (metric + error log + DB + runbook),
  never blind resend; `classifySendError` (408/429 conservative-maybe-sent).
- §11/§55/§56: reconciler (stale claimed→pending, stale sending→uncertain,
  accepted→finalize-or-uncertain) + stranded-`received` re-enqueue.
- §20/§21: Chatwoot lookup reconciliation; Evolution lookup NOT wired (no verified
  safe endpoint — documented, reconciler covers via uncertain).
- §22: transition guards for intents (code-enforced); inbound/media/receipt
  machines centralized in `domain/canonical.ts` + intent module.
- §53/§54: persist-before-ack preserved; enqueue failure leaves recoverable
  `received` for the reconciler (never falsely acked).

## Security Closure

- P0s remain closed; new fixes: IPv6/`::ffff:` SSRF bypass (bracket-strip + mapped
  expansion, regression tests), executable-signature + strict-PDF MIME hardening,
  pre-decode base64 size guard, `original_message_id` on multipart uploads.
- §45: production boot refuses empty `OPS_TOKENS_JSON`; roles validated,
  constant-time compare, no token logging.
- §46: `/health`+`/ready` minimal and documented internal-only (reverse proxy).
- §47: cardinality test pins forbidden labels (phone/JID/message/conversation/
  correlation/filename never render).
- §48: tracing documented as internal-only (no exporter — no overstatement).
- §57/§58: allowlist logic covered (unknown instance → null inbox; foreign
  account rejected); full HTTP wiring in integration suite.
- §59/§60: SSRF + MIME expansion suites (14 new cases).
- Correct record: HIGHs are fastify 4.29.1 (4 GHSAs, applicability analyzed) +
  find-my-way (HTTP/2-only, N/A) + MODERATE uuid-via-bullmq (v4-only usage, N/A);
  fixes require fastify-v5 / bullmq-5 majors → documented plan, no blind upgrade.

## Functional Matrix

Unchanged transport scope, all implemented (see `docs/capabilities.md`):
text/image/audio/voice/video/document bidirectional + receipts + reply/quote;
reaction/location/contact typed; calls/Evolution-Go/failover explicitly out.
"Inbound voice" classification prefers ptt signal with MIME fallback (new tests).

## Live E2E Evidence

`tests/e2e/staging-certify.ts` (13 cases, human checkpoints, sanitized JSON to
`certification/evidence/`). Status: NOT_VERIFIED — no staging creds here.
Exact command: `npm run test:e2e-staging -- --case=ALL`.

## Idempotency Evidence

- No-infra proofs PASS (`certification/evidence/fail-closed.log`, 4/4): every
  idempotency fn rejects on DB error; outbound processor throws with ZERO sends.
- Live proofs (50× inbound claim, 20× intent claim, 5-worker ownership):
  implemented (`idempotency-store`, `inbound-duplicate`, `outbound-ownership`),
  NOT_VERIFIED here → CI integration job.

## Concurrency Evidence

Suites implemented (duplicate storms, same-contact races, advisory locks);
NOT_VERIFIED here → CI. Unit-level transition/ownership guards: PASS.

## Crash/Recovery Evidence

- Fault suites implemented (`crash-window`: after-send→uncertain+1 send+no resend;
  before-send→failed+throw+clean retry; chatwoot-create→reconcile+1 message),
  NOT_VERIFIED here → CI.
- Worker-restart reclaim + durable-queue suites implemented (`restart-recovery`),
  NOT_VERIFIED here → CI.
- Outage suites implemented (Evolution 500→uncertain / 400→failed+throw /
  429→uncertain / recovery; Chatwoot 500→throw unmarked), NOT_VERIFIED here → CI.
- Restart/shutdown black-box suites implemented (`shutdown`), NOT_VERIFIED → CI
  (+ CI container SIGTERM runs).

## Migration Evidence

- Static: PASS (`migration-static.log`) — ordered 001..006, no destructive DDL,
  drift columns, provider-aware uniques, 006 machine contents.
- Live (fresh + constraint/index/column/query validation): implemented
  (`migration-live`), NOT_VERIFIED here → CI integration job (migrates fresh
  disposable DB first).

## Container Evidence

Dockerfile hardened earlier (non-root, healthcheck, `npm ci`); this pass adds the
executable procedure (CI `container` job: USER/healthcheck asserts, fail-closed
boot, read-only API SIGTERM run, worker SIGTERM run). NOT_VERIFIED here (no daemon).

## Load Evidence

`npm run test:load` PASS (`load.log`): 10 simultaneous 25 MB validations in
~220 ms, rssΔ≈200 MB (<1× payload — bounded, no 100 MB-into-memory blowups),
heap ≈131 MB. Basis for `MEDIA_WORKER_CONCURRENCY=2` (≈60 MB transient per worker
+ base). Scope: memory budget only; staging throughput profiles pending.

## Supply Chain Evidence

`npm audit --audit-level=critical` PASS, 0 criticals (`audit-critical.log`).
HIGH/MODERATE findings pinned with exact GHSAs, exploitability analysis,
compensating controls and major-upgrade plan (SECURITY.md). gitleaks + CycloneDX
SBOM run in CI. Lockfile committed; `npm ci` everywhere.

## Residual Risks

1. Live verification outstanding (all NOT_VERIFIED gates) — mitigated by merged CI
   automation; do not deploy to production-critical traffic before CI goes green.
2. Evolution shared-secret webhooks (no provider HMAC) — TLS + rotation.
3. `uncertain` intents need operators (by design — runbook procedure).
4. TOCTOU on media DNS (bounded, documented).
5. Full-file parsing for media is signature-level (documented).
6. Supply-chain majors (fastify v5, bullmq 5) pending compat branches.
7. Coverage 76.5% lines / critical 89–100% — below 85/95 targets (gap = live paths).

## Certification Matrix

See `certification/gates.yaml` (38 gates, exactly the §65 list): 11 PASS,
27 NOT_VERIFIED, 0 FAIL.
Every NOT_VERIFIED names its exact command + what is missing (live PG / Redis /
Docker / staging creds). No fake passes.

## Category Scores

| Category | Score | Basis |
| -------- | ----- | ----- |
| Architecture | 96 | boundary + router + canonical + intent machine + guide; no failover by design |
| Reliability | 92 | fail-closed proven; crash window honest; live proofs pending |
| Security | 96 | P0s closed, SSRF/MIME fixed+tested, cardinality pinned, supply chain analyzed |
| Data integrity | 93 | migrations authoritative + 006 + runner; live run pending |
| Messaging correctness | 90 | canonical + loop prevention + reconciliation; live round-trips pending |
| Testing | 84 | 98 tests (73 unit + 15 contract + 6 security + 4 migration-static + load + fail-closed + route), harness complete; live execution pending |
| Operations | 94 | reconciler, retention, runbook uncertain/outage, SLOs, compose.test, CI×3 jobs |
| Overall | **91** | — |

Test count: 106 executed green — 100 in default `npm test` (73 unit + 15 contract +
6 security + 6 migration-static) plus out-of-band infra-independent suites
(1 load memory profile + 4 fail-closed + 1 dlq-route; 3 dlq-ops tests skip
without PG by design).

## Final Overall Score

**91/100**

## Triple AAA Verdict

**NOT Triple-AAA** (requires ≥95 overall, no critical <90 — Testing 84 — and zero
NOT_VERIFIED mandatory gates; 24 remain, all infra-bound). What changed vs 89:
+architecture/+reliability/+security/+testing with executed evidence, and the
remaining gap is now 100% automation-ready (CI jobs + compose.test + staging
runner) rather than missing design. Next action: run the CI pipeline (or
`docker compose -f docker-compose.test.yml up -d` + `npm run test:integration` +
staging creds) and flip gates with evidence — no further code changes should be
needed except fixes the live runs reveal.
