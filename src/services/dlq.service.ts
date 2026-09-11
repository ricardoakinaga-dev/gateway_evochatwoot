/**
 * Dead-letter lifecycle: exhausted-retry → deadletter, controlled audited replay.
 * Replay is idempotency-aware, returns a replay ID, and records actor/reason.
 * List output NEVER includes raw payloads (diagnostic summary only).
 */
import { v4 as uuidv4 } from 'uuid';
import { query } from './pg';
import { QueueService } from './queue.service';
import { logEvent } from './logger.service';
import { redactObject, safeErrorSummary } from '../security/redaction';
import { metrics } from '../infrastructure/metrics';

export type DlqStatus = 'deadletter' | 'replayed' | 'resolved';

export class DITService {
  static async listItems(limit = 50, offset = 0): Promise<Array<Record<string, unknown>>> {
    const res = await query(
      `SELECT d.dlq_id, d.created_at, d.status, d.event_type, d.last_error_summary, d.attempts,
              r.raw_event_id, r.correlation_id, r.instance, r.remote_jid, r.attempts AS event_attempts, r.message_id
       FROM dlq_events d
       JOIN raw_events r ON d.raw_event_id = r.raw_event_id
       WHERE d.status = 'deadletter'
       ORDER BY d.created_at DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
    return res.rows.map((row: Record<string, unknown>) => redactObject(row, { pii: true }));
  }

  static async count(): Promise<number> {
    const res = await query(`SELECT COUNT(*)::int AS c FROM dlq_events WHERE status='deadletter'`);
    const c = Number(res.rows[0]?.c ?? 0);
    metrics.dlqDepth.set({}, c);
    return c;
  }

  /** Terminal transition after retry budget exhaustion. Safe to call repeatedly. */
  static async writeDeadLetter(rawEventId: string, summary: unknown): Promise<string> {
    const existing = await query(`SELECT dlq_id FROM dlq_events WHERE raw_event_id=$1 AND status='deadletter'`, [
      rawEventId,
    ]);
    if ((existing.rowCount ?? 0) > 0) return String(existing.rows[0].dlq_id);
    const info = await query(`SELECT event_type FROM raw_events WHERE raw_event_id=$1`, [rawEventId]);
    const eventType = String(info.rows[0]?.event_type ?? 'unknown');
    const res = await query(
      `INSERT INTO dlq_events (raw_event_id, event_type, status, last_error_summary, attempts)
       VALUES ($1,$2,'deadletter',$3, (SELECT attempts FROM raw_events WHERE raw_event_id=$1))
       RETURNING dlq_id`,
      [rawEventId, eventType, JSON.stringify(redactObject(safeErrorSummary(summary)))],
    );
    await query(`UPDATE raw_events SET status='failed', updated_at=NOW() WHERE raw_event_id=$1`, [rawEventId]);
    await this.count();
    return String(res.rows[0].dlq_id);
  }

  static async replay(
    id: string,
    mode: 'requeue' | 'process_now' = 'requeue',
    force = false,
    note?: string,
    actor = 'system',
  ): Promise<Record<string, unknown>> {
    void mode; // process_now executes via the same queue path (workers own side effects)
    const res = await query(
      `SELECT d.*, r.raw_event_id, r.payload_raw, r.event_type, r.correlation_id, r.status as raw_status
       FROM dlq_events d
       JOIN raw_events r ON d.raw_event_id = r.raw_event_id
       WHERE d.dlq_id::text = $1 OR d.raw_event_id::text = $1`,
      [id],
    );
    if (res.rowCount === 0) return { status: 'not_found' };
    const item = res.rows[0] as Record<string, unknown>;
    if (!force && item['raw_status'] === 'processed') {
      return { status: 'skipped_already_processed', correlation_id: item['correlation_id'] };
    }
    const replayId = uuidv4();

    if (item['event_type'] === 'WA_INBOUND') {
      const { EvolutionApiNormalizer } = await import('../providers/evolution-api/normalizer');
      const { toLegacy } = await import('../providers/evolution-api/normalizer');
      const normalized = EvolutionApiNormalizer.normalize(item['payload_raw']);
      if (!normalized) return { status: 'failed', reason: 'cannot_renormalize' };
      await QueueService.enqueueInbound({
        rawEventId: item['raw_event_id'],
        normalized: toLegacy(normalized),
        canonical: normalized,
        correlationId: item['correlation_id'],
        isReplay: true,
        replayId,
      });
    } else if (item['event_type'] === 'CW_OUTBOUND') {
      const body = (item['payload_raw'] ?? {}) as Record<string, unknown>;
      const conv = body['conversation'] as Record<string, unknown> | undefined;
      const conversationId = conv?.['id'] ?? body['conversationId'];
      const messageId = body['id'] ?? body['messageId'];
      if (conversationId === undefined || messageId === undefined) {
        return { status: 'failed', reason: 'invalid_payload_structure' };
      }
      await QueueService.enqueueOutbound({
        rawEventId: item['raw_event_id'],
        conversationId,
        messageId,
        content: body['content'],
        inboxId: (body['inbox'] as Record<string, unknown> | undefined)?.['id'],
        accountId: (body['account'] as Record<string, unknown> | undefined)?.['id'],
        isReplay: true,
        replayId,
      });
    } else {
      return { status: 'failed', reason: 'unknown_event_type' };
    }

    await query(`UPDATE dlq_events SET status='replayed', updated_at=NOW() WHERE dlq_id=$1`, [item['dlq_id']]);
    await query(
      `INSERT INTO replay_audit (replay_id, dlq_id, raw_event_id, actor, note, force, result)
       VALUES ($1,$2,$3,$4,$5,$6,'requeued')`,
      [replayId, item['dlq_id'], item['raw_event_id'], actor, note ?? null, force],
    );
    await this.count();
    logEvent('dlq_replay_requeued', 'Item re-queued from DLQ', {
      correlation_id: String(item['correlation_id']),
      event_type: String(item['event_type']),
    });
    return { status: 'requeued', correlation_id: item['correlation_id'], replay_id: replayId };
  }
}
