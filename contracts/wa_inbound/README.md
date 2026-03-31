# WA_INBOUND Contract

## Description
This event represents a normalized incoming message from WhatsApp (via EvolutionAPI).

## Key Fields
- `payload.instance`: Used to route to the correct Chatwoot Inbox.
- `payload.remoteJid`: Used to identify the Contact in Chatwoot.
- `payload.messageId`: Used for deduplication.

## Notes
- Only basic message types are fully supported in Stage 1.
- `media` object is standardized but gateway logic for downloading is future scope.
