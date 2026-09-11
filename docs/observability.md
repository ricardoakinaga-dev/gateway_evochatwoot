# Observability

## Logs (pino, structured JSON)

Every path propagates `correlationId` (+ `event_id`/`job_id`/`provider`/`instance`/
`direction`/`message_id`/`conversation_id` when available). No secrets, no full phone
numbers (`maskPhone`/`maskJid`), no message bodies in routine logs.
Levels: `debug` (dev detail), `info` (lifecycle), `warn` (recoverable abnormal),
`error` (needs attention), `fatal` (cannot continue). Expected duplicates are `info`,
never `error`. Stack traces stay in protected logs; persisted summaries are sanitized.

## Metrics (`GET /metrics`, Prometheus)

`gateway_webhooks_received_total`, `gateway_webhooks_rejected_total`,
`gateway_events_duplicate_total`, `gateway_jobs_enqueued_total`,
`gateway_jobs_processed_total`, `gateway_jobs_failed_total`, `gateway_jobs_retried_total`,
`gateway_dlq_depth`, `gateway_queue_depth`, `gateway_queue_latency_seconds`,
`gateway_processing_latency_seconds`, `gateway_evolution_request_duration_seconds` (wired via
hardened client hook points), `gateway_chatwoot_request_duration_seconds`,
`gateway_media_bytes_processed_total`, `gateway_media_processing_duration_seconds`,
`gateway_unknown_events_total`, `gateway_outbound_uncertain_total` (ambiguous
post-send outcomes needing an operator), `gateway_reconciled_total` (reconciler
actions). Labels are allowlisted (`provider/instance/direction/
type/queue/status/outcome/event_type/code/method/route`) — phone/JID/message/
conversation/correlation/filename values are dropped by construction (pinned by
`tests/unit/metrics-cardinality.test.ts`).

## Traces

Internal spans with OTel-compatible names (`src/infrastructure/tracing.ts`):
`webhook.receive/validate`, `event.persist`, `dedupe.check`, `queue.enqueue/wait`,
`processor.execute`, `provider.send/download_media`, `chatwoot.request`, `media.store`,
`dlq.write`, `replay.execute`. Correlation flows through BullMQ job data.

> Truth (§48): spans are an **internal abstraction only** — `@opentelemetry/api`
> is an optional peer and NO exporter is configured, so nothing leaves the
> process to a collector. The code delegates to the OTel API if present, but
> without exporter configuration there is no distributed tracing backend.
> Do not claim OTel exporting until an exporter + collector are added.

## Health vs readiness

- `/health`: process alive (no downstream calls) — orchestrator liveness.
- `/ready`: Postgres reachable + **Redis PING (direct, bounded — never the
  fail-open dedupe helper)** + schema version + instance map + storage writable
  (storage gates only when `FEATURE_MEDIA=true`) — orchestrator readiness.
  Downstream (Evolution/Chatwoot) outages do NOT fail
  readiness (no restart storms); they surface via metrics/DLQ.
  `/health` and `/ready` carry no secrets and minimal detail; restrict both to
  internal/orchestrator networks at the reverse proxy (§46).
