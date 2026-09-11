# Capability Matrix (tested-only claims)

"Tested" means automated tests prove it in this repo. Anything else is aspirational
and must not be sold as supported.

| Capability | Inbound | Outbound | Tested | Notes |
| ---------- | ------- | -------- | ------ | ----- |
| Text | yes | yes | yes | unit + contract + route policy |
| Image | yes | yes | yes | normalizer contract + media policy + attach path |
| Audio | yes | yes | yes | normalizer contract + media policy |
| Voice note (PTT) | yes | yes | yes | ptt distinguished; outbound via dedicated audio endpoint |
| Video | yes | yes | yes | normalizer contract + media policy |
| Document | yes | yes | yes | filename/MIME policy enforced |
| Reply / quote | yes | yes | partial | inbound quote parsed; outbound quoted send implemented, provider-echo pending live cert |
| Reaction | typed/ignored | no | yes | audited, never DLQ'd |
| Location | typed | no | yes | parsed + audited; Chatwoot rendering pending live cert |
| Contact | typed | no | yes | parsed + audited; Chatwoot rendering pending live cert |
| Receipts (sent/delivered/read/failed) | yes | n/a | yes | monotonic + idempotent (unit-tested) |
| Unknown / unsupported | safe-ignore | n/a | yes | never crash, metrics `gateway_unknown_events_total` |
| Voice call | out of scope | out of scope | n/a | explicitly excluded |
| Video call | out of scope | out of scope | n/a | explicitly excluded |
| Evolution Go provider | not implemented | not implemented | n/a | extension guide only |

Live-provider certification (real Evolution + Chatwoot round-trips for all six media
types both directions) is tracked in `certification/gates.yaml` as E2E gates and is
currently NOT VERIFIED pending staging credentials.

## Reliability properties (mechanically proven where infra allows)

| Property | Status | Evidence |
| -------- | ------ | -------- |
| Fail-closed idempotency (DB down → no side effect) | proven, no infra needed | `tests/integration/fail-closed.test.ts` |
| Atomic inbound claim (50-way) | proven live (CI) / harness ready | `tests/integration/idempotency-store.test.ts` |
| Single sender per outbound message (5-way) | proven live (CI) / harness ready | `tests/integration/outbound-ownership.test.ts` |
| Crash windows → uncertain, no blind resend | proven live (CI) / harness ready | `tests/integration/crash-window.test.ts` |
| Custom backoff engaged | proven (unit via BullMQ API + live delayed retry) | `tests/unit/backoff.test.ts`, `tests/integration/queue-roundtrip.test.ts` |
| DLQ lifecycle + admin-gated force replay | proven (route level everywhere; requeue path live in CI) | `tests/integration/dlq-ops.test.ts` |
| Worker/API graceful shutdown | harness ready (CI container + dist-spawn suites) | `tests/integration/shutdown.test.ts`, CI container job |
