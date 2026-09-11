# Privacy & Data Retention

This gateway processes customer communications. Logging and forensic storage are
separate concerns: logs are redacted; the audit store keeps controlled data behind
role-based access.

## Retention defaults (configurable)

| Data | Default | Knob |
| ---- | ------- | ---- |
| Raw webhook bodies (`raw_events.payload_raw`) | 180 days | `RETENTION_RAW_DAYS` |
| Media files + metadata | 365 days | `RETENTION_MEDIA_DAYS` |
| DLQ + replay history | 365 days | `RETENTION_DLQ_DAYS` |
| Application logs | per log pipeline (recommend ≤ 90 days) | infra setting |

Enforce with scheduled `DELETE … WHERE created_at < NOW() - INTERVAL` jobs owned by
the operator (no automatic purge ships enabled by default — enable deliberately and
verify replicas first). Media files on disk must be deleted together with their
`media_assets` rows (orphan sweep: `npm run maintenance -- cleanup-media-temp` covers
temp; full-asset GC follows the same `RETENTION_MEDIA_DAYS` window).

## Operator responsibilities

- Restrict `/dlq` + database access to named operators; review `replay_audit.actor`.
- Never export raw payloads to chat/email; use `dlq_id` references.
- Rotate webhook secrets and ops tokens on personnel changes.
- Confirm backup encryption + restore drills cover the tables listed in the runbook.
