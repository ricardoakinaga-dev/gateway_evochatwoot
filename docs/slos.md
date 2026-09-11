# SLOs & SLIs

## Objectives (initial, to be tuned from measured behavior)

| Objective | Target |
| --------- | ------ |
| Accepted-webhook durability (persisted before ack) | ≥ 99.99% |
| Duplicate external side effects | ≈ 0 (reconciled + intent-guarded) |
| Message processing success (non-poison) | ≥ 99.9% |
| Queue-to-processing P95 (healthy) | < 2 s |
| Webhook acceptance P95 | < 150 ms |
| Media streams | bounded memory (≤ `MEDIA_MAX_BYTES` resident) |

## Indicators (where to read them)

- Durability: `gateway_webhooks_received_total` vs `raw_events` rows with status
  `enqueued/processed` (gap = loss — must be ~0).
- Duplicates: `gateway_events_duplicate_total` (suppressed) + `inbound_processed`
  / `outbound_intents` reconciliation outcomes (`reconciled`, `duplicate_intent`).
- Success: `gateway_jobs_processed_total{outcome="success"}` / enqueued, by queue.
- Latency: `gateway_queue_latency_seconds`, `gateway_processing_latency_seconds`.
- Failure visibility: `gateway_dlq_depth` (every terminal failure observable).

## Budgets & consequences

Burning durability/success budget freezes non-urgent deploys and triggers runbook
DLQ/queue procedures. Latency-budget burn triggers worker scaling + downstream
(provider/Chatwoot) latency review before feature work.
