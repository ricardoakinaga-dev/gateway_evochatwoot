# Logging Conventions

All logs in CVG Gateway are structured JSON.

## Standard Fields
| Field | Description |
| :--- | :--- |
| `level` | INFO, WARN, ERROR |
| `service` | `cvg-gateway` |
| `env` | `production`, `development` |
| `stage` | The lifecycle stage where the log occurred (see below) |
| `correlation_id` | Trace ID |
| `event_type` | `WA_INBOUND`, `CW_OUTBOUND` |
| `direction` | `inbound`, `outbound` |

## Stages

### Inbound (WhatsApp -> Chatwoot)
1. `api_receive`: Webhook received.
2. `api_auth_ok` / `api_auth_fail`: Secret validation.
3. `api_dedupe_hit` / `api_dedupe_miss`: Idempotency check.
4. `api_enqueue_ok`: Job sent to Redis.
5. `worker_job_received`: Worker picked up job.
6. `worker_chatwoot_contact_ok`: Contact synced.
7. `worker_chatwoot_message_ok`: Message created.

### Outbound (Chatwoot -> WhatsApp)
1. `api_receive`: Webhook received.
2. `api_filter_ignored`: Event filtered (e.g. private note).
3. `api_enqueue_ok`: Job sent to Redis.
4. `worker_evolution_send_ok`: Message sent dynamically.

### DLQ & System
1. `worker_dlq_written`: Job failed max retries, moved to DLQ.
2. `dlq_replay_requeued`: Job moved from DLQ back to Queue.

## Example Log
```json
{
  "level": "INFO",
  "time": "2023-10-27T10:00:00.123Z",
  "service": "cvg-gateway",
  "env": "production",
  "correlation_id": "123-abc",
  "stage": "worker_evolution_send_ok",
  "event_type": "CW_OUTBOUND",
  "direction": "outbound",
  "instance": "cvgbot",
  "remoteJid": "551199999999@s.whatsapp.net",
  "outcome": "success",
  "latency_ms": 250,
  "msg": "Message sent via EvolutionAPI"
}
```
