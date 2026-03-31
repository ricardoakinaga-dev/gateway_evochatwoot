# 03. Event Flow Overview

This document outlines the high-level flow of data between the systems.

**Note**: n8n is strictly OUT of scope for this stage.

## 1. Inbound Flow (WhatsApp -> Chatwoot)

1.  **User** sends message on WhatsApp.
2.  **EvolutionAPI** receives signal and POSTs webhook to **Gateway** (`WA_INBOUND`).
3.  **Gateway**:
    *   Generates `correlation_id` (if not present).
    *   Checks Idempotency (Key: `msg_id` + `instance`).
    *   **If Duplicate**: Ignores and logs.
    *   **If New**:
        *   Maps `instance` -> `inbox_id`.
        *   Lookups/Creates `Contact` in Chatwoot (by phone).
        *   Lookups/Creates `Conversation` in Chatwoot (active conversation).
        *   Creates `Message` in Chatwoot.
4.  **Gateway** responds 200 OK to EvolutionAPI.

## 2. Outbound Flow (Chatwoot -> WhatsApp)

1.  **Agent** replies in Chatwoot.
2.  **Chatwoot** POSTs webhook to **Gateway** (`CW_OUTBOUND`).
3.  **Gateway**:
    *   Generates `correlation_id`.
    *   Checks Idempotency (Key: `cw_msg_id` + `conversation_id`).
    *   **If Duplicate**: Ignores.
    *   **If New**:
        *   Resolves `instance` from `inbox_id`.
        *   Formats payload for EvolutionAPI.
        *   Sends HTTP POST to EvolutionAPI (`/message/sendText` etc).
4.  **Gateway** responds 200 OK to Chatwoot.

## 3. Receipt Flow (WhatsApp -> Chatwoot)

1.  **Message Status Update** (Sent/Delivered/Read) in WhatsApp.
2.  **EvolutionAPI** POSTs webhook to **Gateway** (`WA_RECEIPT`).
3.  **Gateway**:
    *   Normalizes status (e.g., `remote_read` -> `read`).
    *   Forwards status update to Chatwoot (if Chatwoot API supports updating message status, otherwise logs it).
    *   *Note: Chatwoot has limited support for external message status updates; minimum requirement is logging and internal tracking.*

## 4. Instance Status Flow (Evolution -> Gateway)

1.  **Instance Connection Change** (e.g., disconnected, QR code generated).
2.  **EvolutionAPI** POSTs `INSTANCE_STATUS` to **Gateway**.
3.  **Gateway**:
    *   Log/Alert visibility.
    *   Potentially notify a dedicated "System" inbox in Chatwoot or external monitoring (future scope).
