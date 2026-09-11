# ADR-004 — BullMQ processing model

- Status: accepted. Date: 2026-09-11.
- Context: need durable async processing with retries/backoff across API/worker
  processes; no evidence justified replacing BullMQ.
- Decision: keep BullMQ with stable singleton queues (inbound/outbound/media/receipt),
  centralized exponential-backoff-with-jitter, classified errors, and
  application-level idempotency (Redis fast-path + PostgreSQL durable) so N workers
  stay duplicate-safe. No per-enqueue `new Queue()`.
- Consequences: Redis stays ephemeral infra; terminal failures transition to a real
  PostgreSQL DLQ rather than living only in BullMQ failed sets.
