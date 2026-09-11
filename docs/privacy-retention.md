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

Enforced by the maintenance CLI (§61 — dry-run first, explicit `--yes` to apply;
same validated config, structured logs, no secrets):

```bash
npm run maintenance -- retention-cleanup            # dry-run report (default)
npm run maintenance -- retention-cleanup --apply --yes   # destructive: purge old replay_audit → resolved DLQ → unreferenced raw_events → media rows+files
```

Order is FK-safe (DLQ/replay rows reference `raw_events`, so they go first;
`raw_events` still referenced by live DLQ rows are kept). Media files on disk are
deleted together with their `media_assets` rows (traversal-safe); temp orphans via
`cleanup-media-temp`. No automatic purge runs on a timer — schedule deliberately
(cron/systemd) after verifying replicas.

## Operator responsibilities

- Restrict `/dlq` + database access to named operators; review `replay_audit.actor`.
- Never export raw payloads to chat/email; use `dlq_id` references.
- Rotate webhook secrets and ops tokens on personnel changes.
- Confirm backup encryption + restore drills cover the tables listed in the runbook.
