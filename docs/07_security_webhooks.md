# 07. Security & Webhooks

## 1. Webhook Validation

### A. Shared Secret Pattern (Stage 1)
All incoming webhooks (from Evolution or Chatwoot) MUST be validated using a **Shared Secret Token** in the HTTP Headers.

- **Header Name**: `X-CVG-Webhook-Secret`
- **Validation Logic**:
    ```python
    incoming_token = request.headers.get('X-CVG-Webhook-Secret')
    if not secure_compare(incoming_token, ENV['WEBHOOK_SECRET']):
        return 403 Forbidden
    ```
- **Rationale**: Simple to configure in EvolutionAPI and Chatwoot webhooks UI.

### B. HMAC Signature (Future/Optional)
For higher security, an HMAC-SHA256 signature of the payload can be implemented.
- **Header**: `X-Hub-Signature-256`
- **Logic**: `sign(payload, secret)` must match header.

## 2. Secret Management
- **Storage**: Secrets are injected via Environment Variables (`WEBHOOK_SECRET`, `CHATWOOT_API_TOKEN`, `EVOLUTION_API_TOKEN`).
- **Rotation**: Secrets should be rotated quarterly. Rotation requires updating the ENV on the Gateway and the corresponding configuration in the Source System (Evolution/Chatwoot).
- **Log Hygiene**: **NEVER** log the full content of these headers or configuration variables in the application logs.

## 3. Rate Limiting (Future)
- In Stage 1, we rely on infrastructure-level protection (reverse proxy/Cloudflare).
- Future implementations should treat webhooks as untrusted input and apply rate limits per IP or per Tenant.

## 4. Allowlist
- Ideally, only allow traffic from known IPs of the Evolution and Chatwoot servers.
