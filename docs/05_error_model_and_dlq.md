# 05. Error Model & DLQ

## 1. Unified Error Model

Every error raised within the Gateway must map to this structure for consistent handling.

```json
{
  "error_code": "ERR_Examples_001",
  "error_type": "RETRYABLE | FATAL",
  "message": "Human readable description",
  "http_status": 500,
  "provider_response": {} // Optional raw response from upstream
}
```

## 2. Standard Error Codes

| Code | Type | Description |
| :--- | :--- | :--- |
| `ERR_INVALID_PAYLOAD` | **FATAL** | Schema validation failed. Cannot process. |
| `ERR_AUTH_FAILED` | **FATAL** | API Key/Token rejected by destination. Manual intervention needed. |
| `ERR_INSTANCE_NOT_FOUND` | **FATAL** | Event received for unknown instance and no fallback defined. |
| `ERR_CHATWOOT_401` | **FATAL** | Gateway unauthorized to talk to Chatwoot. |
| `ERR_EVOLUTION_404_INSTANCE`| **FATAL** | Instance does not exist in EvolutionAPI. |
| `ERR_RATE_LIMIT` | **RETRYABLE** | 429 received. Backoff and retry. |
| `ERR_TIMEOUT` | **RETRYABLE** | Network timeout. Retry. |
| `ERR_UPSTREAM_5XX`| **RETRYABLE** | Evolution or Chatwoot internal server error. |
| `ERR_MEDIA_DOWNLOAD_FAILED` | **RETRYABLE** | *Future use*. |

## 3. Retries & Backoff
- **Retryable Errors**: Trigger job retry.
- **Strategy**: Exponential Backoff + Jitter.
- **Schedule**: `2s`, `4s`, `8s`, `16s`, `32s`.

## 4. Dead Letter Queue (DLQ)

### When to DLQ?
1.  **After Max Retries**: If `retry_count > 5` for a Retryable error.
2.  **Immediately**: For `FATAL` errors (e.g., Payload Invalid). We don't want to lose the data, but we can't process it automatically.

### DLQ Item Structure
Stored in DB or Queue for manual replay/inspection.

```json
{
  "dlq_id": "uuid",
  "correlation_id": "uuid",
  "event_type": "WA_INBOUND",
  "payload": { ...raw_json... },
  "error_log": [
    {
      "attempt": 1,
      "error_code": "ERR_TIMEOUT",
      "timestamp": "2023-10-01T10:00:00Z"
    },
    {
      "attempt": 6,
      "error_code": "ERR_TIMEOUT",
      "timestamp": "2023-10-01T10:00:32Z"
    }
  ],
  "last_status": "FAILED"
}
```
