/**
 * Persistent idempotency (PostgreSQL) — the durable layer beneath Redis fast-path.
 * - Inbound: claimInbound() inserts the provider identity; duplicate => safe skip.
 * - Outbound: createIntent() before send; claimIntent() for exactly-once worker ownership.
 * - Generic keys: tryClaim() for receipt/media/replay guards.
 */
import { createHash } from 'crypto';
import { query } from './pg';

export async function claimInbound(opts: { provider: string; instance: string; messageId: string }): Promise<boolean> {
  try {
    await query(
      `INSERT INTO inbound_processed (provider, provider_instance_id, provider_message_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [opts.provider, opts.instance, opts.messageId],
    );
    const res = await query(
      `SELECT 1 FROM inbound_processed WHERE provider=$1 AND provider_instance_id=$2 AND provider_message_id=$3
       AND chatwoot_message_id IS NULL
       AND processed_at > NOW() - INTERVAL '1 second'`,
      [opts.provider, opts.instance, opts.messageId],
    );
    return (res.rowCount ?? 0) > 0;
  } catch {
    return true; // fail-open to legacy path when tables predate migration 005
  }
}

export async function markInboundProcessed(opts: {
  provider: string;
  instance: string;
  messageId: string;
  chatwootMessageId?: number;
  conversationId?: number;
}): Promise<void> {
  await query(
    `INSERT INTO inbound_processed (provider, provider_instance_id, provider_message_id, chatwoot_message_id, conversation_id)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (provider, provider_instance_id, provider_message_id)
     DO UPDATE SET chatwoot_message_id = COALESCE(EXCLUDED.chatwoot_message_id, inbound_processed.chatwoot_message_id),
                   conversation_id = COALESCE(EXCLUDED.conversation_id, inbound_processed.conversation_id)`,
    [opts.provider, opts.instance, opts.messageId, opts.chatwootMessageId ?? null, opts.conversationId ?? null],
  );
}

export async function findInboundProcessed(opts: {
  provider: string;
  instance: string;
  messageId: string;
}): Promise<{ chatwoot_message_id: number | null; conversation_id: number | null } | null> {
  const res = await query(
    `SELECT chatwoot_message_id, conversation_id FROM inbound_processed
     WHERE provider=$1 AND provider_instance_id=$2 AND provider_message_id=$3`,
    [opts.provider, opts.instance, opts.messageId],
  );
  return res.rows[0] ?? null;
}

export function outboundIdempotencyKey(opts: {
  provider: string;
  instance: string;
  conversationId: number | string;
  chatwootMessageId: number | string;
}): string {
  const raw = [
    'outbound',
    opts.provider,
    opts.instance,
    String(opts.conversationId),
    String(opts.chatwootMessageId),
  ].join('|');
  return `ob:${createHash('sha256').update(raw).digest('hex').slice(0, 40)}`;
}

/** Create the intent BEFORE any provider send. Idempotent on key. */
export async function createOutboundIntent(opts: {
  idempotencyKey: string;
  provider: string;
  instance: string;
  toRemoteJid: string;
  kind: string;
  payloadHash: string;
}): Promise<'created' | 'exists'> {
  const res = await query(
    `INSERT INTO outbound_intents (idempotency_key, provider, provider_instance_id, to_remote_jid, kind, payload_hash)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (idempotency_key) DO NOTHING`,
    [opts.idempotencyKey, opts.provider, opts.instance, opts.toRemoteJid, opts.kind, opts.payloadHash],
  );
  return (res.rowCount ?? 0) > 0 ? 'created' : 'exists';
}

export async function getOutboundIntent(key: string): Promise<{
  status: string;
  provider_message_id: string | null;
  attempts: number;
} | null> {
  const res = await query(
    `SELECT status, provider_message_id, attempts FROM outbound_intents WHERE idempotency_key=$1`,
    [key],
  );
  return res.rows[0] ?? null;
}

/** Worker claims the intent; only one worker wins (status transition guard). */
export async function claimOutboundIntent(key: string, workerId: string): Promise<boolean> {
  const res = await query(
    `UPDATE outbound_intents SET status='claimed', claimed_by=$2, claimed_at=NOW(), attempts=attempts+1, updated_at=NOW()
     WHERE idempotency_key=$1 AND status IN ('pending','failed')`,
    [key, workerId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function completeOutboundIntent(key: string, providerMessageId?: string): Promise<void> {
  await query(
    `UPDATE outbound_intents SET status='sent', provider_message_id=COALESCE($2, provider_message_id), updated_at=NOW()
     WHERE idempotency_key=$1`,
    [key, providerMessageId ?? null],
  );
}

export async function failOutboundIntent(key: string, error: unknown): Promise<void> {
  await query(
    `UPDATE outbound_intents SET status='failed', last_error=$2::jsonb, updated_at=NOW() WHERE idempotency_key=$1`,
    [key, JSON.stringify(error ?? {}).slice(0, 4000)],
  );
}

/** Generic claim with TTL (receipts, media stages, replay guards). */
export async function tryClaimKey(key: string, owner: string, ttlSeconds: number): Promise<boolean> {
  await query(`DELETE FROM idempotency_keys WHERE expires_at < NOW()`);
  const res = await query(
    `INSERT INTO idempotency_keys (key, owner, expires_at)
     VALUES ($1,$2,NOW() + ($3 || ' seconds')::interval)
     ON CONFLICT (key) DO NOTHING`,
    [key, owner, String(ttlSeconds)],
  );
  return (res.rowCount ?? 0) > 0;
}
