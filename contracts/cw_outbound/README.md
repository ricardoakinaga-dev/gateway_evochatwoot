# CW_OUTBOUND Contract

## Description
This event represents an outgoing message generated within Chatwoot (by a human agent or a Chatwoot automation/bot) that needs to be delivered to WhatsApp.

## Logic
1. The Gateway receives this payload.
2. Uses `payload.inboxId` to resolve the `instance` (via Mapping).
3. Uses the `instance` to send the payload to EvolutionAPI.

## Deduplication
- Key: `conversationId` + `chatwoot_message_id`.
