# Provider Extension Guide (future providers only)

This gateway runs **Evolution API only**. To add a future transport
(Evolution Go, WhatsApp Cloud API, …) implement the boundary — do not touch core.

## 1. Implement the contract

Create `src/providers/<name>/` with:

- `provider.ts`: class implementing `WhatsAppProvider` (`src/providers/contracts.ts`):
  `sendText/Image/Audio/Voice/Video/Document`, `downloadMedia`, `getInstanceStatus`,
  `verifyWebhook`, `normalizeWebhook`, `capabilities()`.
- `normalizer.ts`: map provider webhooks → `CanonicalMessage` (reuse
  `src/domain/identifiers.ts` for JID/phone/dedupe-key normalization).
- `client.ts` (optional): HTTP client via `createHardenedClient()` from
  `src/infrastructure/http.ts` (timeouts, classified retries, correlation, safe logs).

## 2. Declare honest capabilities

Return only **tested** capabilities from `capabilities()`. Untested = `false`.
Update `docs/capabilities.md` with the new column only when automation proves it.

## 3. Register + route

```ts
router.register(new MyProvider()); // explicit; default stays evolution-api
```

Routing rules (instance allowlist → provider) live in the router/service layer —
never in processors.

## 4. Certify

Add versioned contract fixtures under `tests/contract/fixtures/<name>/`
(text/image/audio/voice/video/document/receipt/unknown/malformed) plus tests
mirroring `tests/contract/evolution-normalizer.test.ts`, and extend
`certification/gates.yaml`. No automatic failover: provider switching stays an
explicit, audited operational act (session/ID/pairing semantics make auto-failover unsafe).
