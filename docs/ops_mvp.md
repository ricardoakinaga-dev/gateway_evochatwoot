# Operational Guide: CVG Gateway MVP (Inbound & Outbound)

## 1. Webhook Configuration

### Evolution API (Inbound)
Configure the webhook in your Evolution instance settings.
- **URL**: `https://gateway.cvg.vet/webhooks/evolution`
- **Events**: `MESSAGES_UPSERT` (or equivalent depending on version)
- **Headers**:
    - `X-CVG-Webhook-Secret`: `YOUR_EVOLUTION_SECRET` (Must match env var `WEBHOOK_SECRET_EVOLUTION`)

### Chatwoot (Outbound)
Configure the webhook in Chatwoot Account Settings -> Integrations -> Webhooks.
- **URL**: `https://gateway.cvg.vet/webhooks/chatwoot`
- **Events**: Select specifically `message_created`.
- **Headers**:
    - `X-CVG-Webhook-Secret`: `YOUR_CHATWOOT_SECRET` (Must match env var `WEBHOOK_SECRET_CHATWOOT`)

## 2. Environment Variables Check
Ensure these are set in EasyPanel before deploying:
- `INSTANCE_INBOX_MAP_JSON`: Example `{"cvgbot":1}`. If an instance sends a message and is not in this map, the job will fail.
- `DATABASE_URL` & `REDIS_URL`: Must point to internal services.

## 3. Deployment Steps
1.  **Build**: `npm install && npm run build`
2.  **Migrate**: `npm run migrate` (Runs SQL schemas)
3.  **Start API**: `npm run start:api`
4.  **Start Worker**: `npm run start:worker` (Run as separate service)

## 4. Verification

### Simulate Inbound (Evolution -> Gateway)
```bash
curl -X POST https://gateway.cvg.vet/webhooks/evolution \
  -H "X-CVG-Webhook-Secret: YOUR_EVOLUTION_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "instance": "cvgbot",
    "data": {
      "key": {
        "remoteJid": "5511999999999@s.whatsapp.net",
        "fromMe": false,
        "id": "MSGTEST123"
      },
      "message": {
        "conversation": "Hello World"
      },
      "messageTimestamp": 1698000000
    }
  }'
```
**Expected**: `{"status":"queued", "correlation_id":"..."}`

### Simulate Outbound (Chatwoot -> Gateway)
```bash
curl -X POST https://gateway.cvg.vet/webhooks/chatwoot \
  -H "X-CVG-Webhook-Secret: YOUR_CHATWOOT_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "event": "message_created",
    "message_type": "outgoing",
    "content": "Hello from Agent",
    "id": 888,
    "conversation": { "id": 100 },
    "inbox": { "id": 1 },
    "account": { "id": 1 },
    "sender": { "type": "user", "id": 1, "name": "Dr. Silva" }
  }'
```
**Expected**: `{"status":"queued"}` OR `{"status":"ignored"}` (if filters block it).

## 5. Troubleshooting
- **Logs**: Check `cvg-gateway-worker` logs.
- **Errors**:
    - `ERR_INSTANCE_NOT_FOUND`: Check `INSTANCE_INBOX_MAP_JSON`.
    - `ERR_MAPPING_NOT_FOUND` (Outbound): Means we tried to reply to a conversation that didn't start via the Gateway (so we don't know the WhatsApp number).
