# WA_RECEIPT Contract

## Description
Tracks the lifecycle of an outbound message.

## Usage
- When `status` becomes `read`, the Gateway should try to update the message status in Chatwoot (if API allows) or log it for determining "Response Time" metrics.
- If `status` is `failed`, the `error` object provides details (e.g., number blocked, generic failure).
