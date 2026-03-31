# Ops Guide: Receipts

## Overview
Syncs `sent`, `delivered`, `read` status from WhatsApp to the Gateway DB.

## Impact
- **Database**: Increases write load on `message_status_updates` table.
- **Chatwoot**: Does NOT spam Chatwoot UI by default (logic is in place but disabled/minimized to avoid clutter).

## Validation
- Query DB: `SELECT * FROM message_status_updates ORDER BY created_at DESC LIMIT 10;`
