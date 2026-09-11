# ADR-005 — PostgreSQL as authoritative durable state

- Status: accepted. Date: 2026-09-11.
- Context: critical guarantees (dedupe, intents, DLQ, audit) briefly lived only in
  expiring Redis keys; a restart/eviction could duplicate customer messages.
- Decision: PostgreSQL owns durable truth (`inbound_processed`, `outbound_intents`,
  `idempotency_keys`, `raw_events`, `dlq_events`, `replay_audit`, mappings, media,
  receipts). Redis is fast-path/coordination only and fails open to Postgres.
- Consequences: slightly more DB writes per message; duplicate-side-effect risk
  drops to crash-window-only (documented residual in SECURITY.md).
