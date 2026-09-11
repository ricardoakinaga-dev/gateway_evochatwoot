# Operational Runbook

All commands assume `.env` is configured. Start any investigation from a
`correlation_id`: raw event → job attempts → side effects → media/receipt → DLQ → replay.

## Incident debugging (correlation_id → everything)

```sql
-- 1. raw events + terminal state
SELECT raw_event_id, provider, event_type, status, attempts, last_error, received_at
FROM raw_events WHERE correlation_id = '<cid>' ORDER BY received_at;
-- 2. DLQ + replays
SELECT d.*, (SELECT json_agg(r) FROM replay_audit r WHERE r.dlq_id = d.dlq_id) AS replays
FROM dlq_events d WHERE raw_event_id IN (SELECT raw_event_id FROM raw_events WHERE correlation_id = '<cid>');
-- 3. mappings / intents / media / receipts
SELECT * FROM message_mappings WHERE message_id IN (SELECT message_id FROM raw_events WHERE correlation_id='<cid>');
SELECT * FROM outbound_intents WHERE idempotency_key LIKE '%' ORDER BY created_at DESC LIMIT 20;
SELECT * FROM media_assets WHERE message_id IN (SELECT message_id FROM raw_events WHERE correlation_id='<cid>');
SELECT * FROM message_status_updates WHERE message_id IN (SELECT message_id FROM raw_events WHERE correlation_id='<cid>') ORDER BY status_at;
```

## Evolution unavailable

1. `GET /ready` → still ready (provider outage must not fail readiness).
2. Check `curl $EVOLUTION_BASE_URL/instance/connectionState/<instance>` with apikey.
3. Workers retry with backoff; watch `gateway_jobs_retried_total{queue="outbound"}` and DLQ depth.
4. If instance disconnected: reconnect via Evolution manager, then `monitor` worker
   records `open` in `instance_health`. Replay DLQ only after provider healthy.

## Chatwoot unavailable

1. Inbound keeps accepting (persist → queue → retry → DLQ). Watch queue depth
   `gateway_queue_depth` and BullMQ lag; do NOT purge queues.
2. Verify token/account: `GET $CHATWOOT_BASE_URL/api/v1/accounts/$CHATWOOT_ACCOUNT_ID`.
3. On 429: workers back off automatically; reduce `WORKER_CONCURRENCY` temporarily if needed.
4. After recovery, drain happens automatically; replay only genuinely dead-lettered items.

## Redis unavailable

- API still persists to Postgres; enqueue fails → 5xx to provider → provider retries.
- Dedupe degrades to PostgreSQL-only (fail-open Redis, durable layer authoritative).
- Restart Redis with AOF (`--appendonly yes` in compose); no data migration needed.

## Postgres unavailable

- API `/ready` fails (orchestrator stops routing); webhook callers get 503 and retry.
- Verify pool saturation (`DB_POOL_MAX`, statement timeout) before scaling.
- Restore from backup → run `npm run verify-schema`; see § Database backup for
  newer-external-state reconciliation (intents `claimed` without provider id need review).

## DLQ growing

```bash
npm run maintenance -- dlq-summary
```

- Inspect `last_error_summary` per item (no payloads exposed).
- Fix root cause first (credentials, mapping, provider), then replay:
  `POST /dlq/replay {"id":"<dlq_id>","note":"root cause fixed, requeueing"}` with operator token.

## Queue growing

- Check worker count/health, downstream latency (`*_request_duration_seconds`),
  and whether failures are retryable (logs `category`).
- Scale workers horizontally (idempotency-safe). Never flush queues to "fix" lag.

## Media failures

- `media_assets.status='failed'` + `last_error`: policy (`mime_not_allowed`,
  `oversize`, `mime_mismatch`, `dangerous_signature`, `pdf_signature`) vs provider
  (`ERR_MEDIA_DOWNLOAD`, `ERR_MEDIA_OVERSIZE`).
- Policy rejections are usually permanent — do not blindly replay; adjust
  `MEDIA_ALLOWED_MIME`/`MEDIA_MAX_BYTES` deliberately if business requires.
- SSRF note: URL destinations are validated at check time (literal + resolved IPs);
  a hostile DNS flipping between check and fetch (rebinding) is bounded by redirect
  limits + size/timeout caps, not by pinning — treat `ERR_MEDIA_URL_*` spikes as
  potential abuse and inspect the source instance.

## Staging certification

Media/receipt live matrix runs via `npm run test:e2e-staging -- --case=<CASE|ALL>`
(see `tests/e2e/staging-certify.ts`); evidence lands in `certification/evidence/`.
WhatsApp device legs need the human checkpoints printed by the runner.

## Uncertain outbound intents (§10) — READ THIS FIRST for sending/provider_accepted

An intent in `uncertain` means: the provider send MAY have delivered, and the
gateway will NOT retry it automatically. It is visible via metric
`gateway_outbound_uncertain_total`, error-level logs (`outbound delivery UNCERTAIN`),
`dlq-summary` output, and:

```sql
SELECT idempotency_key, provider_instance_id, to_remote_jid, attempts, uncertain_reason, updated_at
FROM outbound_intents WHERE status='uncertain' ORDER BY updated_at DESC LIMIT 20;
```

Procedure per intent:

1. Check Evolution/Chatwoot for the message (recipient chat, `to_remote_jid`,
   timestamp ≈ `updated_at`). If DELIVERED → nothing to do (optionally note it in
   `uncertain_reason` via SQL with actor + timestamp for the audit trail).
2. If verifiably NOT delivered → explicit operator requeue ONLY (admin act, record
   actor/reason):
   ```sql
   UPDATE outbound_intents SET status='pending', uncertain_reason=NULL, updated_at=NOW()
   WHERE idempotency_key='<key>' AND status='uncertain';
   ```
   then `npm run maintenance -- reconcile --fix` will NOT touch it (already pending);
   the next BullMQ retry of the original job — or a DLQ replay — reclaims and sends.
3. Never bulk-reset `uncertain` → `pending` without per-message verification.

## Stuck messages / stale intents (reconciler, §11)

```bash
npm run maintenance -- reconcile          # dry-run report (default, safe)
npm run maintenance -- reconcile --fix    # apply: reset stale claimed, mark stale sending uncertain, finalize accepted, re-enqueue stranded received events
```

Policy (see `decideStaleIntent`):

- `claimed` stale (>10 min, no `sending` transition) = send never attempted → safe
  reset to `pending` for reclaim.
- `sending` stale = delivery ambiguous → `uncertain` (operator procedure above).
- `provider_accepted` stale with `provider_message_id` = finalize `sent` (no resend);
  without id → `uncertain`.
- `raw_events` stuck in `received` (>10 min, never enqueued — e.g. crash between
  DB commit and queue publish) = re-enqueued idempotently (outbox recovery, §55/56).

`reconcile --fix` never resends `uncertain` and never invents delivery proof.

## Bad provider credentials

- Outbound fails fast with `AUTHENTICATION` (non-retryable → DLQ, no retry storm).
- Rotate `EVOLUTION_API_KEY` / webhook secrets, restart API+workers, replay DLQ.

## Replay procedure

1. Fix root cause. 2. `GET /dlq` (operator) → pick `dlq_id`. 3. `POST /dlq/replay`
   with `{"id","note"}` (operator) or `{"id","force":true,"note"}` (admin only,
   when item shows `processed` but side effect is verifiably missing). 4. Confirm new
   `replay_id` and follow its `correlation_id`.

## Rollback procedure

1. Stop workers first, then API. 2. Deploy previous image tag. 3. Run
   `npm run verify-schema` (migrations are forward-only; old code runs on newer
   schema only if additive — verify before traffic). 4. Start API, then workers.
   5. Watch `/ready`, error rate, DLQ depth for 15 min.

## Database backup / recovery

Nightly `pg_dump` minimum; retain per `docs/privacy-retention.md`. Critical tables:
`conversation_mappings`, `message_mappings`, `inbound_processed`, `outbound_intents`,
`raw_events`, `dlq_events`, `replay_audit`, `media_assets`, `message_status_updates`,
`schema_migrations`. After a restore, external systems (Evolution/Chatwoot) may hold
newer state: reconcile via `npm run maintenance -- reconcile` + claimed-intent review
above. Never claim perfect recovery — document divergences.
