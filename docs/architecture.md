# Architecture

## Context

```mermaid
flowchart LR
    WA[WhatsApp] <--> EVO[Evolution API]
    EVO <--> GW[CVG Messaging Gateway]
    GW <--> CW[Chatwoot]
    GW --> PG[(PostgreSQL)]
    GW --> RD[(Redis / BullMQ)]
    GW --> ST[(Media storage)]
```

The gateway is the controlled integration layer: provider abstraction, canonical
contracts, security, validation, idempotency, durable processing, retries, DLQ,
replay, audit, observability, media handling, recovery.

## Containers

```mermaid
flowchart TB
    subgraph GW[Gateway]
        API[API - Fastify ingress]
        WK[Workers - BullMQ]
        CLI[CLI - migrate / maintenance]
    end
    API --> PG[(PostgreSQL - durable truth)]
    WK --> PG
    API --> RD[(Redis - queues + fast dedupe)]
    WK --> RD
    WK --> ST[(Filesystem media - S3-ready contract)]
    API --> EVO[Evolution API]
    WK --> EVO
    WK --> CW[Chatwoot]
```

API is stateless (scales horizontally); workers scale horizontally behind
application-level idempotency (BullMQ ownership is not trusted alone).

## Components

| Component | Responsibility | Location |
| --------- | -------------- | -------- |
| Provider contracts | `WhatsAppProvider` interface (send/download/status/verify/normalize/capabilities) | `src/providers/contracts.ts` |
| EvolutionApiProvider | Only transport implemented; hardened HTTP, real endpoints only | `src/providers/evolution-api/` |
| ProviderRouter | Explicit selection; today always evolution-api | `src/providers/router.ts` |
| Canonical model | `CanonicalMessage`, `EventEnvelope`, state machines | `src/domain/` |
| Ingress | Auth → validate → normalize → allowlist → persist → dedupe → enqueue | `src/routes/webhook.routes.ts` |
| Processors | inbound / outbound (+intent) / media / receipt / monitor | `src/processors/` |
| Chatwoot adapter | Sole Chatwoot HTTP owner + loop-prevention markers | `src/services/chatwoot.service.ts` |
| Queues | Singleton inbound/outbound/media/receipt, centralized backoff | `src/services/queue.service.ts` |
| Idempotency | Redis fast-path + PostgreSQL durable claims/intents | `src/services/idempotency.service.ts` |
| DLQ/replay | Terminal transition + audited idempotent replay | `src/services/dlq.service.ts` |
| Media pipeline | validate → store → attach; SSRF/MIME/size/traversal guards | `src/infrastructure/media-store.ts` |
| Security | Header auth, roles, redaction, rate limits | `src/security/` |
| Observability | pino logs, Prometheus metrics, OTel-compatible spans | `src/infrastructure/` |

## Inbound sequence

```mermaid
sequenceDiagram
    participant EVO as Evolution API
    participant API as Gateway API
    participant PG as PostgreSQL
    participant Q as BullMQ
    participant W as Inbound worker
    participant CW as Chatwoot
    EVO->>API: POST /webhooks/evolution/* (header secret)
    API->>API: rate-limit, auth, validate, normalize
    API->>PG: INSERT raw_events (durable BEFORE ack)
    API->>PG: claim inbound_processed (durable dedupe)
    API->>Q: enqueue inbound (canonical)
    API->>EVO: 200 {queued}
    Q->>W: job
    W->>W: reconcile processed? resolve inbox/contact/conversation (advisory lock)
    W->>CW: create incoming message (+gateway marker)
    W->>Q: enqueue media (if media type)
    W->>PG: mappings + markInboundProcessed + updateStatus processed
```

## Outbound sequence

```mermaid
sequenceDiagram
    participant CW as Chatwoot
    participant API as Gateway API
    participant Q as BullMQ
    participant W as Outbound worker
    participant EVO as Evolution API
    CW->>API: POST /webhooks/chatwoot (message_created/outgoing/user)
    API->>API: eligibility (loop-prevention) + account allowlist
    API->>Q: enqueue outbound
    Q->>W: job
    W->>W: create outbound_intent (persistent, idempotent)
    W->>W: claim intent (exactly-once across workers)
    W->>EVO: sendText / sendMedia / sendWhatsAppAudio
    W->>W: complete intent + record provider message id
```

## Media sequence (inbound)

```text
provider.downloadMedia → validateMediaMeta (allowlist+sniff+size)
→ storeBuffer (bounded-buffer ≤ MEDIA_MAX_BYTES, hashed, internal key) → chatwoot.uploadAttachment
→ media_assets attached (idempotent by instance+message+sha)
```

> Terminology (§15): inbound Evolution media is **bounded-buffer, not streaming** —
> the Evolution `getBase64FromMediaMessage` endpoint only exposes base64, so one
> bounded buffer per job is unavoidable. Bounds: HTTP `maxBodyLength`, pre-decode
> base64 size guard, post-decode cap, `MEDIA_WORKER_CONCURRENCY=2` (see load
> evidence in `docs/certification-report.md`). Outbound Chatwoot fetch is likewise
> bounded-buffer with the same caps + SSRF guard.

Outbound mirrors it: Chatwoot attachment → SSRF-guarded fetch → policy check → provider send.

## Failure handling / DLQ / replay

- Worker errors are classified (`TRANSIENT/PERMANENT/VALIDATION/AUTHENTICATION/
  RATE_LIMIT/DEPENDENCY/UNKNOWN/CONFLICT`). Retryable → BullMQ backoff (exponential
  + jitter); permanent or budget-exhausted → `dlq_events` terminal row + audit.
- `POST /dlq/replay` (operator; `force` = admin + note) re-enqueues idempotently and
  writes `replay_audit` with actor, reason, replay ID. Originals stay immutable.
- Receipts are monotonic (`queued<sent<delivered<read`, `failed` terminal-ish);
  out-of-order/duplicate receipts never regress state.

## Provider boundary

Core (`processors/`, `application/`, `services/` except adapters) depends on
`WhatsAppProvider` via `getProviderRouter().current()` — never on Evolution HTTP
shapes. Verified by grep gate (no `EvolutionService` imports outside its shim).

## Canonical contracts

`CanonicalMessage` v1 (`CANONICAL_SCHEMA_VERSION=1`): provider, instance, message id,
direction, remoteJid/phone, type (12 values incl. `unknown`/`unsupported`), text,
media, quote, ISO-8601 timestamp, providerMetadata. `EventEnvelope` versions queue/
audit/replay payloads for future compatibility.
