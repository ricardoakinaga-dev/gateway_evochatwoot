# Deployment

## Topology (minimum production)

- 1+ API replicas (stateless; behind reverse proxy terminating TLS).
- 1+ worker replicas (horizontal-safe via durable idempotency).
- Managed PostgreSQL (backups on) + Redis with AOF persistence.
- Filesystem media volume (`MEDIA_STORAGE_PATH`, e.g. `/data/media`).

## Build & ship

```bash
docker build -t cvg-gateway:<sha> .
docker run --env-file .env -p 8080:8080 cvg-gateway:<sha>          # API (default CMD)
docker run --env-file .env cvg-gateway:<sha> node dist/worker.js   # worker
```

Image: deterministic `npm ci`, production deps only, non-root `gateway` (uid 1001),
`HEALTHCHECK /health`, exec-form CMD (SIGTERM reaches node), read-only-fs compatible
(mount `/data/media` + `/tmp` writable).

## Startup order

1. `postgres` + `redis` healthy → 2. `npm run migrate` → 3. `npm run verify-schema`
   → 4. start API → 5. start workers. API/workers refuse to boot when schema is behind.

## Production env checklist

- `NODE_ENV=production`, real URLs, strong unique secrets (no placeholders).
- `OPS_TOKENS_JSON` populated (otherwise ops endpoints fail closed).
- `DB_SSL_MODE=require` + `DB_SSL_CA_PATH`; `REDIS_URL=rediss://…` when cross-network.
- `ALLOW_LEGACY_QUERY_SECRET=false`, `ALLOW_RUNTIME_DDL=false`, `TRUST_PROXY=true`
  (when behind proxy), sane `BODY_LIMIT_BYTES` / rate limits.
- Secrets via injection (mounted files/env from vault), never baked into images.

## Scaling & limits

- Queue depth/latency metrics drive worker count; `WORKER_CONCURRENCY` per replica.
- Webhook acceptance P95 target <150 ms; non-media processing P95 <2 s (see SLOs).
- Media capped by `MEDIA_MAX_BYTES` (default 25 MB); larger flows need streaming
  provider endpoints, not bigger JSON bodies.
- Redis is ephemeral infra (queues/fast dedupe); durable truth is PostgreSQL only.
