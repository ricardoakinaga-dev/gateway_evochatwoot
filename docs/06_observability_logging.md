# 06. Observability & Logging

## 1. Structured Logging Requirement
All logs MUST be strictly JSON formatted. Plain text logs are not allowed for business logic.

## 2. Mandatory Fields

| Field | Description |
| :--- | :--- |
| `timestamp` | ISO 8601 UTC |
| `level` | `INFO`, `WARN`, `ERROR`, `DEBUG` |
| `service` | `cvg-gateway` |
| `env` | `production`, `staging` |
| `correlation_id` | Unique trace ID for the request |
| `event_type` | `WA_INBOUND`, `CW_OUTBOUND`, etc. |
| `instance` | Evolution instance name |
| `remoteJid` | WhatsApp ID (if applicable) |
| `direction` | `inbound` or `outbound` |
| `outcome` | `success`, `retry`, `failed`, `deduplicated` |
| `latency_ms` | Processing time in ms (for final step logs) |

## 3. Log Examples

### A. Inbound Process Success
```json
{
  "timestamp": "2023-10-27T10:00:00.123Z",
  "level": "INFO",
  "service": "cvg-gateway",
  "env": "production",
  "correlation_id": "123e4567-e89b-12d3-a456-426614174000",
  "event_type": "WA_INBOUND",
  "instance": "cvgbot",
  "remoteJid": "551199999999@s.whatsapp.net",
  "conversationId": 1205,
  "direction": "inbound",
  "outcome": "success",
  "latency_ms": 150,
  "msg": "Message successfully routed to Chatwoot"
}
```

### B. Outbound Send Success
```json
{
  "timestamp": "2023-10-27T10:00:05.456Z",
  "level": "INFO",
  "service": "cvg-gateway",
  "env": "production",
  "correlation_id": "987fcdeb-51a2-43c1-X567-987654321000",
  "event_type": "CW_OUTBOUND",
  "instance": "cvgbot",
  "remoteJid": "551199999999@s.whatsapp.net",
  "direction": "outbound",
  "outcome": "success",
  "latency_ms": 230,
  "msg": "Message successfully sent via EvolutionAPI"
}
```

### C. Inbound Failed (Retryable)
```json
{
  "timestamp": "2023-10-27T10:05:00.000Z",
  "level": "WARN",
  "service": "cvg-gateway",
  "env": "production",
  "correlation_id": "123e4567-e89b-12d3-a456-426614174000",
  "event_type": "WA_INBOUND",
  "instance": "cvgbot",
  "remoteJid": "551199999999@s.whatsapp.net",
  "direction": "inbound",
  "outcome": "retry",
  "error_code": "ERR_CONNECTION_REFUSED",
  "attempt": 1,
  "msg": "Chatwoot unavailable, scheduling retry"
}
```
