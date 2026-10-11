/**
 * Persistent idempotency (PostgreSQL) — the durable layer beneath the Redis fast-path.
 *
 * FAIL-CLOSED CONTRACT (§4): every function in this module THROWS on database
 * failure. Callers MUST NOT interpret an exception as ownership granted and MUST
 * NOT execute external side effects (Evolution send, Chatwoot create) when
 * ownership cannot be proven. The only fail-open component is the Redis
 * fast-path (dedupe.service), which is safe exclusively because this durable
 * layer re-verifies atomically before any side effect.
 *
 * - Inbound: claimInbound() is a single atomic INSERT … ON CONFLICT DO NOTHING
 *   RETURNING. Row returned = claim acquired. No row = duplicate. No timing
 *   heuristics, no second SELECT (§5).
 * - Outbound: create → claim → sending → provider_accepted → sent, with
 *   failed/uncertain branches (see domain/intent.ts). Resend is legal ONLY
 *   from states provably unsent (pending/failed where failure predates send).
 */
import { createHash } from 'crypto';
import { query } from './pg';
import { assertOutboundTransition, type OutboundIntentStatus } from '../domain/intent';

/**
 * Atomic inbound claim. Returns true ONLY when this caller inserted the row.
 * Throws on DB failure → caller must retry later without side effects.
 */
export async function claimInbound(opts: { provider: string; instance: string; messageId: string }): Promise<boolean> {
  const res = await query(
    `INSERT INTO inbound_processed (provider, provider_instance_id, provider_message_id)
     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING provider_message_id`,
    [opts.provider, opts.instance, opts.messageId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markInboundProcessed(opts: {
  provider: string;
  instance: string;
  messageId: string;
  chatwootMessageId?: number;
  conversationId?: number;
  downstreamMessageId?: string;
  downstreamConversationId?: string;
}): Promise<void> {
  await query(
    `INSERT INTO inbound_processed
       (provider, provider_instance_id, provider_message_id, chatwoot_message_id, conversation_id,
        downstream_message_id, downstream_conversation_id, delivered_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
     ON CONFLICT (provider, provider_instance_id, provider_message_id)
     DO UPDATE SET chatwoot_message_id = COALESCE(EXCLUDED.chatwoot_message_id, inbound_processed.chatwoot_message_id),
                   conversation_id = COALESCE(EXCLUDED.conversation_id, inbound_processed.conversation_id),
                   downstream_message_id = COALESCE(EXCLUDED.downstream_message_id, inbound_processed.downstream_message_id),
                   downstream_conversation_id = COALESCE(EXCLUDED.downstream_conversation_id, inbound_processed.downstream_conversation_id),
                   delivered_at = NOW()`,
    [
      opts.provider,
      opts.instance,
      opts.messageId,
      opts.chatwootMessageId ?? null,
      opts.conversationId ?? null,
      opts.downstreamMessageId ?? null,
      opts.downstreamConversationId ?? null,
    ],
  );
}

export async function findInboundProcessed(opts: {
  provider: string;
  instance: string;
  messageId: string;
}): Promise<{
  chatwoot_message_id: number | null;
  conversation_id: number | null;
  downstream_message_id: string | null;
  downstream_conversation_id: string | null;
  delivered_at: Date | null;
} | null> {
  const res = await query(
    `SELECT chatwoot_message_id, conversation_id, downstream_message_id, downstream_conversation_id, delivered_at
     FROM inbound_processed
     WHERE provider=$1 AND provider_instance_id=$2 AND provider_message_id=$3`,
    [opts.provider, opts.instance, opts.messageId],
  );
  return (res.rows[0] as {
    chatwoot_message_id: number | null;
    conversation_id: number | null;
    downstream_message_id: string | null;
    downstream_conversation_id: string | null;
    delivered_at: Date | null;
  } | undefined) ?? null;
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

/**
 * Create the intent BEFORE any provider send. Idempotent on key.
 * Throws on DB failure → caller must not send.
 */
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

export interface OutboundIntent {
  status: OutboundIntentStatus;
  provider_message_id: string | null;
  attempts: number;
  to_remote_jid: string;
  kind: string;
}

export async function getOutboundIntent(key: string): Promise<OutboundIntent | null> {
  const res = await query(
    `SELECT status, provider_message_id, attempts, to_remote_jid, kind FROM outbound_intents WHERE idempotency_key=$1`,
    [key],
  );
  const row = res.rows[0] as
    | {
        status: OutboundIntentStatus;
        provider_message_id: string | null;
        attempts: number;
        to_remote_jid: string;
        kind: string;
      }
    | undefined;
  return row ?? null;
}

/**
 * Worker claims the intent; exactly one worker wins (status transition guard).
 * Returns false when another worker owns it or the state is not claimable
 * (sending/provider_accepted/sent/uncertain are NEVER auto-claimed).
 * Throws on DB failure → caller must not send.
 */
export async function claimOutboundIntent(key: string, workerId: string): Promise<boolean> {
  const res = await query(
    `UPDATE outbound_intents SET status='claimed', claimed_by=$2, claimed_at=NOW(), attempts=attempts+1, updated_at=NOW()
     WHERE idempotency_key=$1 AND status IN ('pending','failed')`,
    [key, workerId],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Claimed → sending. Persisted BEFORE the provider call (§9). Throws on DB failure. */
export async function markOutboundSending(key: string): Promise<boolean> {
  const res = await query(
    `UPDATE outbound_intents SET status='sending', updated_at=NOW()
     WHERE idempotency_key=$1 AND status='claimed'`,
    [key],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Sending → provider_accepted. Persisted IMMEDIATELY after provider success,
 * before mappings/audit finalization (§9). Throws on DB failure.
 */
export async function markProviderAccepted(key: string, providerMessageId?: string): Promise<boolean> {
  const res = await query(
    `UPDATE outbound_intents
     SET status='provider_accepted', provider_message_id=COALESCE($2, provider_message_id),
         provider_accepted_at=NOW(), updated_at=NOW()
     WHERE idempotency_key=$1 AND status IN ('sending','claimed')`,
    [key, providerMessageId ?? null],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Provider_accepted/sending/claimed → sent (finalization). Throws on DB failure. */
export async function completeOutboundIntent(key: string, providerMessageId?: string): Promise<void> {
  const res = await query(
    `UPDATE outbound_intents
     SET status='sent', provider_message_id=COALESCE($2, provider_message_id), updated_at=NOW()
     WHERE idempotency_key=$1 AND status IN ('provider_accepted','sending','claimed')`,
    [key, providerMessageId ?? null],
  );
  if ((res.rowCount ?? 0) === 0) {
    const cur = await getOutboundIntent(key);
    if (!cur) throw new Error('ERR_INTENT_MISSING: intent vanished before completion');
    assertOutboundTransition(cur.status, 'sent');
    throw new Error(`ERR_INTENT_STATE: cannot complete from ${cur.status}`);
  }
}

/**
 * → failed. Legal ONLY for pre-send errors or provider REJECTIONS (4xx/auth),
 * i.e. delivery provably did not happen. Never call for maybe-sent errors.
 */
export async function failOutboundIntent(key: string, error: unknown): Promise<void> {
  await query(
    `UPDATE outbound_intents SET status='failed', last_error=$2::jsonb, updated_at=NOW()
     WHERE idempotency_key=$1 AND status IN ('pending','claimed','sending','provider_accepted')`,
    [key, JSON.stringify(error ?? {}).slice(0, 4000)],
  );
}

/**
 * → uncertain. For ambiguous post-send outcomes (maybe-sent transport errors,
 * finalization failures after accept). Terminal for automatic processing;
 * requires operator reconciliation. Never auto-resends.
 */
export async function markOutboundUncertain(key: string, reason: string): Promise<void> {
  await query(
    `UPDATE outbound_intents SET status='uncertain', uncertain_reason=$2, updated_at=NOW()
     WHERE idempotency_key=$1 AND status IN ('claimed','sending','provider_accepted','failed')`,
    [key, reason.slice(0, 1000)],
  );
}

/**
 * Operator-only explicit requeue: uncertain → pending (requires note at the
 * call site; recorded in replay_audit by the caller). Never called automatically.
 */
export async function requeueUncertainIntent(key: string): Promise<boolean> {
  const res = await query(
    `UPDATE outbound_intents SET status='pending', uncertain_reason=NULL, updated_at=NOW()
     WHERE idempotency_key=$1 AND status='uncertain'`,
    [key],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Generic claim with TTL (receipt/media/replay guards).
 * Throws on DB failure → caller must treat as "ownership unproven" (fail closed).
 * Returns true ONLY when this caller inserted the key.
 */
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
