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
`gateway_unknown_events_total`. Labels are allowlisted (`provider/instance/direction/
type/queue/status/outcome/event_type/code/method/route`) — phone/message IDs forbidden.

## Traces

OTel-compatible spans (`src/infrastructure/tracing.ts`; delegates to
`@opentelemetry/api` when installed, else structured span logs):
`webhook.receive/validate`, `event.persist`, `dedupe.check`, `queue.enqueue/wait`,
`processor.execute`, `provider.send/download_media`, `chatwoot.request`, `media.store`,
`dlq.write`, `replay.execute`. Correlation flows through BullMQ job data.

## Health vs readiness

- `/health`: process alive (no downstream calls) — orchestrator liveness.
- `/ready`: Postgres reachable + schema version + instance map + storage writable —
  orchestrator readiness. Downstream (Evolution/Chatwoot) outages do NOT fail
  readiness (no restart storms); they surface via metrics/DLQ.
