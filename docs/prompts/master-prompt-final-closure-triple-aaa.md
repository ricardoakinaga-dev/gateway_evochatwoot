# MASTER PROMPT — FINAL CLOSURE TO STATE OF ART / TRIPLE AAA (cópia arquivada)

> Cópia fiel do prompt de fechamento recebido em 2026-09-11, arquivada em `docs/prompts/`
> conforme solicitado ("salve uma copia do seguinte prompt na pasta docs em seguida
> implemente todo o conteudo do prompt").
> Origem: solicitação do operador do repositório `ricardoakinaga-dev/gateway_evochatwoot`.
> Nada neste arquivo é executado automaticamente — é o registro da diretriz que
> originou o fechamento Triple AAA descrito em `docs/certification-report.md`.

Repository:

`https://github.com/ricardoakinaga-dev/gateway_evochatwoot`

Current maturity:

**Hardened Release Candidate ~90/100**

Target:

**STATE OF ART / TRIPLE AAA**

* overall score >= 95/100
* no critical category below 90
* zero unresolved P0 blockers
* no known silent message-loss path
* no unsafe fail-open idempotency path
* all mandatory certification gates mechanically verified

Current runtime decision:

**Evolution API is the ONLY production WhatsApp provider.**

Architecture requirement:

**Single-provider runtime, multi-provider-ready architecture.**

Do NOT implement Evolution Go now.

Do NOT implement voice calls or video calls.

The required message transport scope remains:

* text
* image
* audio
* voice note
* video
* document
* receipts/status where supported

All required transport types must work bidirectionally:

```text
WhatsApp
→ Evolution API
→ gateway_evochatwoot
→ Chatwoot
```

and:

```text
Chatwoot
→ gateway_evochatwoot
→ Evolution API
→ WhatsApp
```

---

# 1. ROLE

Act as:

* Principal Software Architect
* Staff Backend Engineer
* Distributed Systems Engineer
* Security Engineer
* SRE
* Test Engineer
* Production Readiness Auditor

Do not stop at analysis or recommendations.

Inspect the repository truth first, then implement every necessary change.

Preserve existing good architecture.

Do not rewrite working code for stylistic reasons.

---

# 2. FIRST PRINCIPLE

This gateway is 24/7 messaging infrastructure.

Every major implementation decision must answer:

```text
Can this lose a customer message?
Can this duplicate a customer message?
Can this expose customer data?
Can this incorrectly report healthy?
Can this get stuck without operator visibility?
```

If the answer is “possibly”, add safeguards and tests.

---

# 3. DO NOT TRUST EXISTING CLAIMS

The repository already contains:

* provider abstraction
* canonical model
* migrations
* persistent idempotency
* DLQ
* media pipeline
* observability
* CI
* certification report

Treat documentation as evidence to verify, not as truth.

Re-inspect implementation and execute all possible gates.

---

# 4. PRIMARY CURRENT BLOCKER — FAIL-OPEN IDEMPOTENCY

The current repository contains fail-open behavior around durable idempotency.

This is unacceptable for Triple AAA.

Search for patterns such as:

```ts
.catch(() => true)
```

or:

```ts
catch {
  return true;
}
```

around:

* inbound idempotency
* outbound intent creation
* outbound intent claiming
* media claims
* replay guards
* critical persistence

Replace unsafe fail-open semantics with fail-closed behavior where a side effect could be duplicated.

Mandatory invariant:

```text
cannot prove idempotency ownership
→ MUST NOT execute external side effect
→ classify dependency failure
→ retry later
```

Never send to Evolution or create Chatwoot messages merely because PostgreSQL idempotency is temporarily unavailable.

---

# 5. FIX `claimInbound()`

Current logic must NOT infer claim ownership through a timestamp heuristic like:

```sql
processed_at > NOW() - INTERVAL '1 second'
```

Use atomic ownership.

Preferred design:

```sql
INSERT INTO inbound_processed (...)
VALUES (...)
ON CONFLICT DO NOTHING
RETURNING ...
```

Semantics:

```text
row returned
→ claim acquired
```

```text
no row returned
→ duplicate / claim not acquired
```

No timing heuristic.

No second SELECT to infer who inserted.

Add concurrency tests proving this under simultaneous execution.

---

# 6. INBOUND DUPLICATE INVARIANT

Mechanically prove:

```text
same provider
+
same provider_instance
+
same provider_message_id
```

processed concurrently by 2, 10, or 50 workers results in:

```text
exactly one effective Chatwoot message
```

The test must use real PostgreSQL.

Do not rely only on mocks.

---

# 7. FIX OUTBOUND INTENT FAIL-OPEN

Current outbound path must never allow:

```text
claimOutboundIntent SQL failure
↓
assume true
↓
send WhatsApp
```

Mandatory behavior:

```text
intent claim unavailable
→ no provider call
→ retry
```

Likewise:

```text
createOutboundIntent failure
→ no send
```

Never interpret DB failure as “intent already exists” without proof.

---

# 8. OUTBOUND OWNERSHIP INVARIANT

Mechanically prove:

```text
same Chatwoot outgoing message
→ maximum one active sender
```

under:

* duplicate webhook
* concurrent workers
* worker retry
* worker restart
* Redis retry delivery

Use real Postgres + Redis.

---

# 9. OUTBOUND CRASH WINDOW

The known residual risk is:

```text
Evolution accepts message
↓
process crashes
↓
intent not marked sent
↓
retry may send again
```

Reduce this risk materially.

Introduce explicit states such as:

```text
pending
claimed
sending
provider_accepted
sent
failed
uncertain
```

Design legal transitions.

Before provider call:

```text
claimed → sending
```

Immediately after provider success:

```text
sending → provider_accepted
```

Then persist final mappings/status.

If process dies while state is:

```text
sending
```

or:

```text
provider_accepted
```

do NOT blindly retry.

Introduce reconciliation policy.

---

# 10. UNCERTAIN DELIVERY STATE

If provider result cannot be durably reconciled after crash, represent this honestly:

```text
UNCERTAIN
```

Do not pretend success or failure.

Operator visibility must exist.

Add:

* metric
* log
* DB state
* runbook procedure

for uncertain outbound intents.

---

# 11. RECONCILIATION WORKER / COMMAND

Implement a safe reconciler for stale intents.

Examples:

```text
claimed too long
sending too long
provider_accepted but not finalized
failed with ambiguous provider response
```

The reconciler must:

* inspect intent state
* inspect available mappings
* query provider state if Evolution API supports a safe lookup
* never invent delivery proof
* avoid blind resend
* classify unreconcilable cases as `uncertain`

Expose as:

```text
npm run reconcile
```

or equivalent maintenance command.

---

# 12. READINESS BUG — REDIS MUST BE REAL

The readiness endpoint must NOT rely on a helper that fails open.

Implement a direct Redis probe.

For example:

```text
PING
```

against the actual Redis connection.

Mandatory readiness condition:

```text
ready =
postgres healthy
AND redis healthy
AND schema compatible
AND instance mapping valid
AND media storage healthy when media enabled
```

Do not report ready if BullMQ cannot function.

---

# 13. LIVENESS VS READINESS

Preserve:

```text
/health = process alive
```

and:

```text
/ready = process able to safely accept work
```

Do not make liveness fail just because Chatwoot or Evolution is temporarily unavailable.

But readiness must fail if critical internal infrastructure required to durably accept work is unavailable.

---

# 14. MEDIA STORAGE READINESS

If media feature is enabled:

```text
FEATURE_MEDIA=true
```

verify:

* storage path exists
* writable
* expected driver available
* sufficient basic access

If media is required for declared v2 capabilities, readiness must reflect storage failure.

---

# 15. MEDIA MEMORY SAFETY

Current implementation may still materialize whole buffers.

Audit actual behavior.

For Evolution inbound, if Evolution API only exposes base64, bounded-buffer behavior may be unavoidable.

Then:

* enforce strict pre/post size caps
* reject oversized base64 safely
* avoid unnecessary duplicate buffers
* minimize copies
* document memory budget

For Chatwoot outbound attachments, prefer streaming if supported.

Do not claim “streaming” if implementation is buffer-based.

Use accurate terminology in docs.

---

# 16. MEMORY BUDGET TESTS

Create tests/load profile to verify bounded memory under concurrent media.

Example:

```text
10 simultaneous 25 MB media jobs
```

Measure:

* RSS
* heap
* buffer usage
* completion time

Set an operational concurrency recommendation.

If workerConcurrency=5 is safer for media, document separate media concurrency.

Consider separate worker concurrency per queue.

---

# 17. VOICE NOTE CLASSIFICATION

Do not infer voice note solely from:

```text
audio/ogg
```

if more precise metadata exists.

Prefer canonical message type:

```text
audio
voice
```

MIME should be a fallback.

Preserve provider/Chatwoot metadata where available.

Add tests for:

* OGG regular audio
* voice/PTT
* MPEG audio
* other valid audio types

---

# 18. CENTRALIZE IDENTIFIER NORMALIZATION

Eliminate provider-local simplistic logic like:

```ts
remoteJid.split('@')[0]
```

when canonical identifier utilities already exist.

Use one normalized path for:

* JID → phone
* E.164 normalization
* remote IDs
* device suffixes
* invalid numbers

Provider adapters may translate canonical IDs, but should not duplicate normalization logic.

---

# 19. CONVERSATION RACE TEST

Mechanically test:

```text
10 simultaneous first inbound messages
from same unknown contact
```

Expected:

```text
one contact
one mapped conversation
10 messages
```

No duplicate conversation creation.

Use real Postgres and realistic Chatwoot mock.

---

# 20. CHATWOOT SIDE EFFECT RECONCILIATION

If:

```text
Chatwoot message creation succeeds
↓
gateway crashes before mapping save
```

retry must avoid creating another Chatwoot message where possible.

Use:

* stable metadata
* original provider message ID
* lookup/reconciliation endpoint if available
* local side-effect intent state

Implement the strongest possible guarantee.

Document residual limits if Chatwoot lacks idempotency support.

---

# 21. EVOLUTION SIDE EFFECT RECONCILIATION

Investigate the actual installed Evolution API capabilities.

Do not invent endpoints.

If Evolution exposes lookup by message ID or send status retrieval, use it.

If not:

* persist intent before send
* persist transition to sending
* classify ambiguous post-send crash as uncertain
* do not blind resend without policy

---

# 22. MESSAGE STATE MACHINES

Formalize state transitions.

Inbound event:

```text
received
validated
enqueued
processing
processed
retrying
failed
deadletter
duplicate
ignored
```

Outbound intent:

```text
pending
claimed
sending
provider_accepted
sent
failed
uncertain
```

Media:

```text
pending
downloading
validating
stored
attaching
attached
failed
deadletter
```

Receipt:

```text
received
mapped
applied
pending_reconciliation
ignored
```

Add transition guards or clearly centralized transition functions.

---

# 23. MONOTONIC RECEIPTS

Prove status ordering.

Example:

```text
read
```

must never later regress to:

```text
delivered
```

unless provider semantics explicitly justify it.

Create ordered status model and tests.

---

# 24. OUT-OF-ORDER EVENT TESTS

Test:

```text
receipt before message mapping
read before delivered
duplicate receipt
media event after text event
mapping created after receipt
```

Persist pending reconciliation rather than dropping useful events.

---

# 25. REAL INTEGRATION TEST STACK

Build real integration tests with:

* PostgreSQL
* Redis
* BullMQ
* fake Evolution HTTP server
* fake Chatwoot HTTP server

Use Docker Compose or Testcontainers.

Do not mock Postgres/Redis in these suites.

---

# 26. REQUIRED INTEGRATION TESTS

At minimum:

```text
webhook → durable raw event → queue → worker → Chatwoot mock
Chatwoot webhook → outbound intent → queue → worker → Evolution mock
```

And:

```text
duplicate inbound
duplicate outbound
retry on 500
no retry on validation error
429 handling
DB unavailable
Redis unavailable
```

---

# 27. REAL E2E STAGING HARNESS

Create a staging E2E harness for real credentials.

Do not hardcode secrets.

Support environment variables.

Tests should exercise real:

* Evolution API
* Chatwoot

Required live matrix:

```text
TEXT inbound/outbound
IMAGE inbound/outbound
AUDIO inbound/outbound
VOICE inbound/outbound
VIDEO inbound/outbound
DOCUMENT inbound/outbound
RECEIPTS
```

If actual WhatsApp device interaction cannot be fully automated, create a semi-automated certification runner with explicit human checkpoint.

Do not mark PASS without evidence.

---

# 28. E2E EVIDENCE

For every live E2E case capture:

* correlation ID
* provider message ID
* Chatwoot message ID
* timestamp
* outcome
* attachment metadata where relevant

Never include secrets.

Store sanitized evidence under:

```text
certification/evidence/
```

---

# 29. CONCURRENCY SUITE

Required scenarios:

```text
50 duplicate Evolution webhooks concurrently
50 duplicate Chatwoot outgoing webhooks concurrently
20 simultaneous messages same contact
20 simultaneous receipts same message
10 simultaneous media jobs same message
multiple workers
```

Assert effective side effects, not only DB rows.

---

# 30. CRASH-INJECTION SUITE

Create deterministic crash/fault points.

Examples:

```text
after intent claim
before provider send
after provider send
before intent complete
after Chatwoot create
before mapping save
after media store
before Chatwoot attach
```

Use injected fault hooks enabled only in tests.

Verify restart behavior.

---

# 31. WORKER RESTART TESTS

Test:

```text
worker receives job
↓
worker killed
↓
new worker starts
↓
job recovered
```

Expected:

* no silent loss
* no uncontrolled duplicate side effect
* explicit uncertain state if exact reconciliation impossible

---

# 32. REDIS RESTART TEST

Simulate Redis restart.

Verify:

* API readiness becomes false
* worker reconnects
* jobs resume
* no silent loss
* queues remain usable after recovery

---

# 33. POSTGRES RESTART TEST

Simulate PostgreSQL restart.

Verify:

* readiness false
* no external side effect when durable idempotency unavailable
* retries happen after recovery
* no accidental duplicate sends

This test is mandatory because fail-closed idempotency depends on it.

---

# 34. CHATWOOT OUTAGE TEST

Simulate:

* timeout
* 500
* 429
* prolonged outage
* recovery

Verify:

```text
retry policy
backoff
DLQ after budget
replay after recovery
```

---

# 35. EVOLUTION OUTAGE TEST

Same for Evolution:

* timeout
* 500
* 429
* connection reset

Verify classification and retry.

---

# 36. REAL DLQ CERTIFICATION

Mechanically prove:

```text
job fails N times
↓
deadletter record exists
↓
raw event terminal state visible
↓
operator can list
↓
operator can replay
↓
actor/note/replay_id recorded
```

Also test:

```text
force replay requires admin
```

---

# 37. DLQ REPLAY IDEMPOTENCY

Replay the same DLQ item multiple times.

Expected behavior must be deterministic and safe.

Do not create duplicate effective side effects.

---

# 38. GRACEFUL SHUTDOWN TEST

Send SIGTERM while:

* API has active request
* inbound job active
* outbound job active
* media job active

Verify:

* no new jobs accepted by worker
* active job settles or is safely released
* connections close
* process exits within timeout
* restart recovers correctly

---

# 39. CONTAINER CERTIFICATION

Actually execute:

```bash
docker build
```

Then run container with:

* non-root user
* read-only filesystem if supported
* explicit writable media mount
* tmpfs if needed
* healthcheck

Verify API and worker images/commands.

Do not leave container gate unverified.

---

# 40. SUPPLY CHAIN CLOSURE

Current audit may contain high-severity transitive findings through BullMQ/uuid.

Investigate current package versions.

Do not blindly upgrade.

If BullMQ 5.x resolves findings:

1. create compatibility branch/change
2. run full queue integration tests
3. verify custom backoff behavior
4. verify worker APIs
5. verify QueueEvents
6. verify reconnect
7. migrate if safe

Goal:

```text
npm audit --audit-level=high
```

should ideally pass.

If not possible without unacceptable breakage, document exact CVE/advisory, exploitability, compensating controls, and upgrade plan.

---

# 41. VERIFY CUSTOM BACKOFF

Current queues may specify:

```text
backoff: { type: 'custom' }
```

Ensure BullMQ Worker actually receives the matching custom backoff strategy.

A helper like:

```ts
computeBackoffDelay()
```

is useless unless wired into BullMQ settings correctly.

Write a test proving retry delay behavior.

This is a high-priority verification item.

---

# 42. QUEUE EVENT COVERAGE

Audit whether media/receipt QueueEvents are needed for observability/shutdown.

Ensure queue resources are consistently closed.

No hidden Redis connections should survive shutdown.

---

# 43. READY STATE AND QUEUE HEALTH

Optionally verify queue connection readiness and stalled jobs.

Readiness should be based on infrastructure required to accept work safely, not external business dependencies that can be retried.

---

# 44. RATE LIMIT DISTRIBUTION

Current in-memory rate limiter may behave independently per API replica.

For one replica this is acceptable.

For multiple replicas, document this limitation.

If production will run >1 API replica, implement distributed rate limiting or explicitly scope in-memory limit as defense-in-depth only.

Do not over-engineer if deployment remains single API replica.

---

# 45. OPS AUTH TOKEN STORAGE

`OPS_TOKENS_JSON` is acceptable initially, but audit:

* constant-time comparison
* no token logging
* role validation
* minimum secret quality
* production misconfiguration fail-closed

Add startup warning/failure if privileged ops endpoints exist but no auth tokens configured in production.

---

# 46. READINESS ACCESS

Decide whether `/ready` should be internal-only.

If public exposure is unnecessary, document reverse proxy/network restriction.

Do not put sensitive details in response.

---

# 47. METRICS CARDINALITY AUDIT

Verify metrics labels never include:

* phone
* JID
* message ID
* conversation ID
* correlation ID
* filename

Confirm high-cardinality values are scrubbed or rejected by construction.

Keep labels low cardinality.

---

# 48. TRACING QUALITY

Verify correlation survives:

```text
HTTP → DB → queue → worker → provider/Chatwoot
```

If OpenTelemetry is only “compatible” but not actually exporting, either:

* implement exporter configuration, or
* document clearly that spans are internal abstraction only

Do not overstate telemetry.

---

# 49. COVERAGE CLOSURE

Current overall coverage is below target.

Raise meaningful coverage to:

```text
>= 85% overall
>= 95% critical domain/security/idempotency paths
```

Do not add trivial tests merely to increase percentage.

Priority uncovered modules:

* idempotency
* queue
* workers
* DB repositories
* DLQ
* media
* ops routes
* startup/shutdown

---

# 50. MUTATION TESTING

Add mutation testing for especially critical pure logic if practical:

* identifier normalization
* state transitions
* retry classification
* receipt monotonicity
* auth role checks
* media validation

Use a bounded scope to avoid excessive CI cost.

---

# 51. MIGRATION LIVE TESTS

Run:

```text
empty DB → migrations 001..latest
```

Then test upgrade from prior real schema state.

Validate:

* columns
* constraints
* indexes
* schema version

Also verify application queries against fresh migrated DB.

---

# 52. SCHEMA DRIFT TEST

Add automated test that detects runtime expectations diverging from migrations.

Examples:

* required columns
* types
* unique constraints
* indexes used by idempotency

---

# 53. DATABASE FAIL-CLOSED POLICY

Document and enforce:

```text
Postgres unavailable
→ gateway may accept nothing that cannot be durably recorded
```

Webhook response behavior must avoid acknowledging work that has not been durably stored.

This is critical.

---

# 54. WEBHOOK ACK SEMANTICS

For inbound provider webhook:

```text
do not return successful queued acknowledgment
until durable raw event persistence and queue acceptance are complete
```

If persistence succeeds but queue publish fails:

* retain recoverable state
* use outbox/recovery strategy
* do not silently lose event

---

# 55. OUTBOX CLOSURE

If not already fully implemented, use a durable outbox or equivalent for:

```text
DB commit
→ queue publish
```

so a crash between these steps does not strand an event forever.

A recovery process must re-enqueue unpublished durable events.

---

# 56. QUEUE PUBLISH RECOVERY

Implement maintenance/reconciliation for:

```text
event status = received/validated
but no active queue job
```

This prevents “persisted but forgotten” events.

---

# 57. CHATWOOT ACCOUNT VALIDATION

Reverify configured account/inbox allowlists.

Test forged-but-authenticated webhook with unexpected account/inbox.

Must reject or ignore safely.

---

# 58. INSTANCE ALLOWLIST TEST

Unknown Evolution instance must not route.

Test:

```text
valid secret
unknown instance
```

Expected:

* safe rejection/ignore according to policy
* audit
* metric
* no Chatwoot side effect

---

# 59. MEDIA SSRF TEST EXPANSION

Test URLs targeting:

```text
127.0.0.1
localhost
169.254.169.254
10.0.0.0/8
172.16.0.0/12
192.168.0.0/16
IPv6 loopback
IPv6 local ranges
DNS rebinding-style resolution
redirect to private IP
```

If DNS pinning is not implemented, add robust host resolution validation around media fetches.

---

# 60. MIME TEST EXPANSION

Test:

* `.jpg` with executable body
* PDF declared as image
* OGG valid
* MP4 valid
* oversized media
* no Content-Type
* malformed base64
* corrupted file signature

---

# 61. RETENTION EXECUTION

If retention policies exist only in docs/config, implement actual cleanup job/command.

For:

* old raw events
* media
* resolved DLQ
* logs where app-managed
* temp files

Make cleanup dry-run capable.

---

# 62. MAINTENANCE COMMAND SAFETY

Maintenance CLI commands must:

* use same validated config
* structured logging
* dry-run where destructive
* require explicit confirmation flag where appropriate
* never expose secrets

---

# 63. DOCUMENTATION TRUTH UPDATE

After implementation, update:

* README
* capabilities
* certification report
* runbook
* architecture
* SLOs
* security docs

Remove claims no longer accurate.

Mark buffer-based media accurately if still buffer-based.

---

# 64. CAPABILITY MATRIX MUST BE EVIDENCE-BASED

Only mark:

```text
Tested = yes
```

after executed evidence.

Do not infer testing from implementation.

---

# 65. PRODUCTION CERTIFICATION GATES

Update `certification/gates.yaml`.

Mandatory gates:

```text
BUILD
FORMAT
LINT
TYPECHECK
UNIT
CONTRACT
SECURITY
MIGRATION_STATIC
MIGRATION_LIVE
INTEGRATION
E2E_TEXT_IN
E2E_TEXT_OUT
E2E_IMAGE_IN
E2E_IMAGE_OUT
E2E_AUDIO_IN
E2E_AUDIO_OUT
E2E_VOICE_IN
E2E_VOICE_OUT
E2E_VIDEO_IN
E2E_VIDEO_OUT
E2E_DOCUMENT_IN
E2E_DOCUMENT_OUT
RECEIPTS
IDEMPOTENCY_INBOUND
IDEMPOTENCY_OUTBOUND
CONCURRENCY
CRASH_WINDOW
DLQ
DLQ_REPLAY
GRACEFUL_SHUTDOWN
REDIS_RECOVERY
POSTGRES_RECOVERY
CHATWOOT_RECOVERY
EVOLUTION_RECOVERY
CONTAINER
LOAD_BASELINE
SUPPLY_CHAIN
DOCUMENTATION
```

Every gate must contain:

* exact command
* evidence location
* status
* timestamp
* commit SHA

---

# 66. ZERO FAKE PASS POLICY

Allowed statuses:

```text
PASS
FAIL
NOT_VERIFIED
```

Never mark PASS because code “looks correct”.

---

# 67. FINAL SCORE STANDARD

Triple AAA only if:

```text
overall >= 95
architecture >= 95
reliability >= 95
security >= 95
data integrity >= 95
messaging correctness >= 95
testing >= 90
operations >= 95
```

Do not round up or reinterpret.

and:

```text
zero P0
zero unsafe fail-open side-effect paths
zero mandatory gates NOT_VERIFIED
```

except truly external manual WhatsApp limitations explicitly accepted by operator.

---

# 68. SUGGESTED EXECUTION PHASES

## Phase A — Reliability Closure

Fix:

* inbound atomic claim
* outbound fail-closed intents
* state machine
* uncertain delivery
* reconciliation

## Phase B — Readiness & Infrastructure Truth

Fix:

* Redis real probe
* readiness composition
* storage readiness
* DB fail-closed

## Phase C — Integration Infrastructure

Build:

* disposable Postgres
* disposable Redis
* Evolution mock
* Chatwoot mock
* real workers

## Phase D — Concurrency & Fault Injection

Prove:

* duplicate safety
* race safety
* crash windows
* restart behavior

## Phase E — Live Staging E2E

Certify:

* text
* image
* audio
* voice
* video
* document
* receipts

## Phase F — Supply Chain / Container / Load

Close remaining gates.

## Phase G — Final Triple AAA Certification

Re-run everything from clean checkout.

---

# 69. CLEAN CHECKOUT CERTIFICATION

Final certification must be performed from:

```text
fresh git clone
```

not from a dirty development environment.

Then:

```bash
npm ci
npm run format
npm run lint
npm run typecheck
npm test
npm run migrate
npm run verify-schema
npm run build
docker build ...
```

plus integration/E2E/recovery/load suites.

---

# 70. FINAL REQUIRED REPORT

Create/update:

```text
docs/certification-report.md
```

with:

## Executive Summary

## Commit SHA

## Environment

## Architecture Changes

## Reliability Closure

## Security Closure

## Functional Matrix

## Live E2E Evidence

## Idempotency Evidence

## Concurrency Evidence

## Crash/Recovery Evidence

## Migration Evidence

## Container Evidence

## Load Evidence

## Supply Chain Evidence

## Residual Risks

## Certification Matrix

## Category Scores

## Final Overall Score

## Triple AAA Verdict

---

# 71. SUCCESS INVARIANTS

These must be mechanically demonstrated.

### A

```text
one Evolution inbound message
→ max one effective Chatwoot message
```

### B

```text
one Chatwoot outgoing message
→ max one intended Evolution send
```

### C

```text
Postgres unavailable
→ no unsafe external side effect
```

### D

```text
Redis unavailable
→ readiness false
→ no falsely healthy instance
```

### E

```text
accepted webhook
→ durable evidence exists
```

### F

```text
terminal failure
→ observable state exists
```

### G

```text
retry exhausted
→ DLQ
```

### H

```text
DLQ replay
→ authenticated actor + note + replay ID
```

### I

```text
worker crash
→ no silent loss
```

### J

```text
unknown/unsupported provider event
→ no crash
```

### K

```text
media exceeds policy
→ rejected safely
```

### L

```text
secrets/PII
→ not exposed in normal logs/metrics/public endpoints
```

---

# 72. EXPLICIT NON-GOALS

Do NOT implement:

* Evolution Go
* WhatsApp voice calls
* WhatsApp video calls
* SIP
* WebRTC
* automatic provider failover
* unnecessary frontend
* AI agent features
* unrelated CVG systems

Stay focused on messaging gateway closure.

---

# 73. FINAL INSTRUCTION

Do not return only recommendations.

Implement all safe repository changes.

Run every available gate.

Repair failures.

Re-run until green.

For gates requiring unavailable real credentials:

* implement harness
* document exact execution command
* mark `NOT_VERIFIED`
* never fabricate success

However, the goal of this pass is to reduce `NOT_VERIFIED` gates as close to zero as technically possible.

The target state is:

```text
gateway_evochatwoot
=
production-grade
fail-closed
idempotent
recoverable
observable
secure
provider-abstracted
media-complete
mechanically-certified
```

with:

```text
Evolution API = only active provider
```

and quality target:

**STATE OF ART / TRIPLE AAA**

Me entregue um programa State of Art, Triplo AAA de qualidade.
