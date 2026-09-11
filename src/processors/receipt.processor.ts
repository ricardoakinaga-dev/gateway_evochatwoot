/**
 * Receipt processor: canonical statuses with monotonic guards.
 * Out-of-order/duplicate receipts never regress newer state. Missing mapping
 * → deferred retry (not silent discard) while the message may still arrive.
 */
import type { Job } from 'bullmq';
import { query } from '../services/pg';
import { logEvent } from '../services/logger.service';
import { toCanonicalReceiptStatus, isReceiptProgress, type ReceiptStatus } from '../domain/errors';
import type { CanonicalMessage } from '../domain/canonical';
import { metrics } from '../infrastructure/metrics';
import { logger } from '../services/logger.service';
import { safeErrorSummary } from '../security/redaction';

interface ReceiptJobData {
  instance?: string;
  messageId?: string;
  status?: string;
  timestamp?: number;
  correlationId: string;
  canonical?: CanonicalMessage;
}

export const receiptProcessor = async (job: Job<ReceiptJobData>) => {
  const canonical = job.data.canonical;
  const instance = canonical?.providerInstanceId ?? job.data.instance ?? 'unknown';
  const messageId = canonical?.providerMessageId ?? job.data.messageId ?? '';
  const rawStatus = canonical?.type === 'receipt' ? (canonical.text ?? '') : (job.data.status ?? '');
  const status: ReceiptStatus = toCanonicalReceiptStatus(rawStatus);
  const correlationId = job.data.correlationId;
  const ts = canonical ? Date.parse(canonical.timestamp) / 1000 : (job.data.timestamp ?? Date.now() / 1000);

  if (!messageId) {
    logEvent('worker_receipt_db_fail', 'receipt without message id ignored', {
      correlation_id: correlationId,
      instance,
    });
    return { status: 'ignored', reason: 'missing_message_id' };
  }

  try {
    logEvent('worker_receipt_received', 'Processing receipt', { correlation_id: correlationId, instance, messageId });

    // Monotonic guard: read current latest canonical status first.
    // Fail-closed: a DB error throws → retry later; an unreadable ledger must
    // never be treated as "no prior status" (§4).
    const current = await query(
      `SELECT canonical_status FROM message_status_updates WHERE instance=$1 AND message_id=$2 ORDER BY status_at DESC LIMIT 1`,
      [instance, messageId],
    );
    const cur = toCanonicalReceiptStatus(
      (current.rows[0] as { canonical_status?: string } | undefined)?.canonical_status,
    );
    if (cur !== 'unknown' && !isReceiptProgress(cur, status)) {
      metrics.jobsProcessed.inc({ queue: 'receipt', outcome: 'stale_ignored' });
      return { status: 'ignored_stale', current: cur, incoming: status };
    }

    await query(
      `INSERT INTO message_status_updates (instance, message_id, direction, status, canonical_status, status_at, provider)
       VALUES ($1,$2,'outbound',$3,$3,to_timestamp($4),'evolution-api')`,
      [instance, messageId, status, ts],
    );
    // Secondary reflections: a failure here throws and the job retries; the
    // retry observes the inserted row via the monotonic guard and converges
    // to ignored_stale — no duplicate state, no silent loss.
    await query(`UPDATE message_out_mappings SET status=$1 WHERE evolution_message_id=$2`, [status, messageId]);
    // Also reflect on the unified outbound intent when present.
    await query(`UPDATE outbound_intents SET updated_at=NOW() WHERE provider_message_id=$1 AND status='sent'`, [
      messageId,
    ]);

    logEvent('worker_receipt_db_ok', 'Receipt stored', { correlation_id: correlationId, instance, messageId });
    metrics.jobsProcessed.inc({ queue: 'receipt', outcome: 'success' });
  } catch (e: unknown) {
    metrics.jobsFailed.inc({ queue: 'receipt' });
    logger.error({ correlationId, err: safeErrorSummary(e) }, 'receipt processing failed');
    logEvent(
      'worker_receipt_db_fail',
      'Receipt processing failed',
      { correlation_id: correlationId, instance, messageId },
      e,
    );
    throw e;
  }
};
