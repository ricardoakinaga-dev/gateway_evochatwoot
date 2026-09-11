/**
 * Outbound intent state machine (§9, §22) + provider send-error classification.
 *
 * Legal transitions:
 *   pending → claimed → sending → provider_accepted → sent
 *   pending | claimed → failed            (pre-send error: mapping/validation/media-fetch)
 *   claimed | sending | provider_accepted → failed   (provider REJECTED: 4xx/auth — provably not delivered)
 *   sending → uncertain                   (ambiguous post-send crash / maybe-sent transport error)
 *   provider_accepted → uncertain         (mappings could not be finalized after accept)
 *   failed → claimed                      (retry re-claim; resend only from states provably unsent)
 *   uncertain → pending                   (OPERATOR-ONLY explicit requeue with note; never automatic)
 *   * → deadletter                        (terminal, via DLQ path)
 *
 * Crash-window policy:
 *   - 'claimed' stale  = send never attempted (sending transition not persisted) → safe to reset to pending.
 *   - 'sending' stale  = provider may have processed → NEVER auto-resend → uncertain.
 *   - 'provider_accepted' stale = provider accepted but finalization missing → finalize sent if
 *     provider_message_id present, else uncertain.
 *
 * All transition decisions are pure functions (unit-tested without infra).
 */

export type OutboundIntentStatus =
  'pending' | 'claimed' | 'sending' | 'provider_accepted' | 'sent' | 'failed' | 'uncertain' | 'deadletter';

const OUTBOUND_TRANSITIONS: Record<OutboundIntentStatus, readonly OutboundIntentStatus[]> = {
  pending: ['claimed', 'failed', 'deadletter'],
  claimed: ['sending', 'failed', 'deadletter'],
  sending: ['provider_accepted', 'failed', 'uncertain', 'deadletter'],
  provider_accepted: ['sent', 'failed', 'uncertain', 'deadletter'],
  sent: [],
  failed: ['claimed', 'deadletter'],
  uncertain: ['pending', 'deadletter'],
  deadletter: [],
};

export function isLegalOutboundTransition(from: OutboundIntentStatus, to: OutboundIntentStatus): boolean {
  return OUTBOUND_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertOutboundTransition(from: OutboundIntentStatus, to: OutboundIntentStatus): void {
  if (!isLegalOutboundTransition(from, to)) {
    throw new Error(`ERR_ILLEGAL_INTENT_TRANSITION: ${from} → ${to}`);
  }
}

/**
 * Classify a provider-send failure into delivery knowledge.
 * - 'not-sent': the request provably never reached provider processing
 *   (DNS failure, connection refused, request build error, provider 4xx rejection).
 *   Safe to mark failed → retry reclaims and resends.
 * - 'maybe-sent': the provider may have processed the send (response timeout,
 *   connection reset mid-flight, 5xx, unknown transport error).
 *   MUST become uncertain — never blind-resend.
 */
export type SendKnowledge = 'not-sent' | 'maybe-sent';

const NOT_SENT_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_INVALID_URL',
  'ERR_BAD_REQUEST',
]);

export function classifySendError(err: unknown): SendKnowledge {
  const e = err as {
    code?: string;
    message?: string;
    response?: { status?: number };
    isAxiosError?: boolean;
    request?: unknown;
  } | null;
  const status = typeof e?.response?.status === 'number' ? e.response.status : undefined;
  // Provider explicitly rejected (4xx incl. auth/validation): provably not delivered.
  // EXCEPT 408/429: throttled/timed-out requests may have been processed server-side.
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return 'not-sent';
  }
  if (status === 408 || status === 429) return 'maybe-sent';
  const code = typeof e?.code === 'string' ? e.code : '';
  if (NOT_SENT_CODES.has(code)) return 'not-sent';
  const msg = typeof e?.message === 'string' ? e.message : '';
  // Request was built but no response received and no transport proof either way.
  if (
    /timeout|timed out|socket hang up|ECONNRESET|EPIPE|ETIMEDOUT|ECONNABORTED|5\d\d|internal server error|bad gateway|service unavailable|gateway timeout/i.test(
      `${code} ${msg}`,
    )
  ) {
    return 'maybe-sent';
  }
  // 5xx with status parsed above falls here only if status missing; default conservative.
  if (status !== undefined && status >= 500) return 'maybe-sent';
  // Unknown: conservative — a thrown error from the send path means we cannot
  // prove non-delivery.
  return e?.isAxiosError === true || e?.request !== undefined ? 'maybe-sent' : 'maybe-sent';
}

/** Stale-intent thresholds for the reconciler (overridable via env in maintenance CLI). */
export const RECONCILE_DEFAULTS = {
  /** claimed older than this with no sending transition = send never attempted. */
  staleClaimedMs: 10 * 60 * 1000,
  /** sending older than this = ambiguous window exceeded. */
  staleSendingMs: 10 * 60 * 1000,
  /** provider_accepted older than this without finalization = finalize/uncertain. */
  staleAcceptedMs: 10 * 60 * 1000,
  /** raw_events stuck in received (persisted but never enqueued) older than this. */
  strandedReceivedMs: 10 * 60 * 1000,
} as const;

/** Reconciler decision for a stale intent (pure; side effects live in maintenance CLI). */
export type ReconcileDecision =
  | { action: 'reset-pending'; reason: string }
  | { action: 'mark-uncertain'; reason: string }
  | { action: 'finalize-sent'; reason: string }
  | { action: 'leave'; reason: string };

export function decideStaleIntent(intent: {
  status: OutboundIntentStatus;
  updatedAtMs: number;
  nowMs: number;
  providerMessageId: string | null;
  attempts: number;
}): ReconcileDecision {
  const age = intent.nowMs - intent.updatedAtMs;
  switch (intent.status) {
    case 'claimed':
      return age >= RECONCILE_DEFAULTS.staleClaimedMs
        ? { action: 'reset-pending', reason: `claimed stale ${Math.round(age / 1000)}s without sending transition` }
        : { action: 'leave', reason: 'claimed within window' };
    case 'sending':
      return age >= RECONCILE_DEFAULTS.staleSendingMs
        ? { action: 'mark-uncertain', reason: `sending stale ${Math.round(age / 1000)}s, delivery ambiguous` }
        : { action: 'leave', reason: 'sending within window' };
    case 'provider_accepted':
      if (age < RECONCILE_DEFAULTS.staleAcceptedMs) return { action: 'leave', reason: 'accepted within window' };
      return intent.providerMessageId
        ? { action: 'finalize-sent', reason: 'provider accepted with message id, finalization missing' }
        : { action: 'mark-uncertain', reason: 'accepted without provider message id' };
    default:
      return { action: 'leave', reason: `no stale policy for ${intent.status}` };
  }
}
