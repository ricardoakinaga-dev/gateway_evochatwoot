# 01. Scope & Objectives

## 1. Goal
The primary goal of the CVG Gateway is to serve as the **core messaging hub** for Centro Veterinário Guarapiranga, validating, routing, and ensuring reliability of messages between WhatsApp (via EvolutionAPI) and the human support platform (Chatwoot).

## 2. In-Scope (What the Gateway DOES)
1.  **Receive Inbound Messages**: Accepts webhook events from EvolutionAPI (WhatsApp).
2.  **Receive Outbound Messages**: Accepts webhook events from Chatwoot (Agent replies).
3.  **Standardize Contracts**: Converts provider-specific payloads into a normalized internal JSON format.
4.  **Route Messages**: Directs inbound messages to the correct Chatwoot Inbox based on the Evolution Instance.
5.  **Deduplication**: Guarantees that the same message event is not processed multiple times.
6.  **Reliability**: Ensures "At Least Once" delivery with retries and Dead Letter Queue (DLQ).
7.  **Observability**: Logs every event with a consistent `correlation_id` across the lifecycle.
8.  **Instance Status Monitoring**: Tracks connection state (online/offline/qr) of WhatsApp instances.

## 3. Anti-Scope (What the Gateway DOES NOT DO in Stage 1)
1.  **No Automation/Bot Logic**: The gateway does not "reply" to users. It only routes.
2.  **No n8n Integration**: Automation via n8n is strictly out of scope for this stage.
3.  **No Media Storage**: The gateway does not download or store media files (images/audio) internally; it passes URLs.
4.  **No Multi-Tenant Logic**: Supports only a single tenant ("CVG") initially, though data structures allow future expansion.
5.  **No EasyPanel Management**: The gateway does not interact with the hosting infrastructure (EasyPanel/Docker) APIs.
6.  **No Dynamic Provisioning**: It does not create new instances in Evolution or Inboxes in Chatwoot automatically.

## 4. Interfaces

### Inbound Webhooks (Inputs)
- **POST /webhook/evolution**: Endpoint to receive `WA_INBOUND`, `WA_RECEIPT`, and `INSTANCE_STATUS` events.
- **POST /webhook/chatwoot**: Endpoint to receive `CW_OUTBOUND` events.

### Outbound Commands (Outputs)
- **EvolutionAPI Client**: Sends HTTP requests to EvolutionAPI to send messages (text/media).
- **Chatwoot Client**: Sends HTTP requests to Chatwoot to create contacts, conversations, and messages.

## 5. Future Considerations (Non-Blocking)
- **Media Handling**: Future versions may download media to S3 compatible storage to prevent link expiration.
- **Advanced Routing**: Routing based on contact tags or content keywords (e.g. directing "Emergency" to a specific inbox).
- **Rate Limiting**: Per-instance or per-tenant rate limiting.
