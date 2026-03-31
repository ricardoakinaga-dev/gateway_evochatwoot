# 02. Definition of Done (DoD)

For the Gateway to be considered "Done" and ready for production, it must pass the following measurable criteria:

## 1. "Não Duplica" (Idempotency)
- **Criteria**: Sending the exact same `WA_INBOUND` or `CW_OUTBOUND` payload 5 times in rapid succession must result in **exactly 1** successful processing operation (1 message created in destination).
- **Validation**:
    - The logs must show 1 "Processed" event and 4 "Skipped/Deduplicated" events.
    - Destination system (Chatwoot/WhatsApp) receives only 1 message.
- **Key Strategy**: Redis-based deduplication using standardized keys defined in `04_idempotency_and_dedupe.md`.

## 2. "Não Perde Mensagem" (Reliability)
- **Criteria**: A message is considered "safe" once the Gateway responds `200 OK` to the webhook source.
- **Validation**:
    - If downstream (Chatwoot/Evolution) is down, the message must be persisted (Queue/DB) and retried.
    - Zero dropped messages during standard deployment rolling updates.

## 3. "DLQ/Retry" (Resilience)
- **Criteria**: Transparent handling of transient vs. permanent errors.
- **Specs**:
    - **Retry Strategy**: Exponential backoff (e.g., 2s, 4s, 8s, 16s, 32s).
    - **Max Claims**: 5 attempts before moving to DLQ.
    - **DLQ**: Messages that fail all retries are moved to a specific "Dead Letter Queue" or table for manual inspection, preserving the original payload and error reason.

## 4. "Healthcheck" (Operational Readiness)
- **Endpoints**:
    - `GET /health` (Liveness): Returns 200 OK if the service process is running.
    - `GET /ready` (Readiness): Returns 200 OK only if connections to Dependencies (Redis, Database) are active.
- **Validation**: Rolling restart scripts must check `/ready` before routing traffic.

## 5. "Logs com correlation_id" (Traceability)
- **Criteria**: 100% of log lines associated with a request flow must define `correlation_id`.
- **Format**: JSON structural logging.
- **Validation**:
    - Grep logs for a specific unique `correlation_id` shows the full story: Reception -> Dedupe Check -> Transformation -> External Call -> Result.
