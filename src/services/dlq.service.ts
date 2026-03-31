import { query } from './pg';
import { QueueService } from './queue.service';
import { logEvent } from './logger.service';

export class DITService {
    static async listItems(limit: number = 50, offset: number = 0) {
        const sql = `
      SELECT d.dlq_id, d.created_at, d.status, d.event_type, d.last_error_summary,
             r.raw_event_id, r.correlation_id, r.instance, r.remote_jid, r.attempts, r.payload_raw
      FROM dlq_events d
      JOIN raw_events r ON d.raw_event_id = r.raw_event_id
      WHERE d.status = 'deadletter'
      ORDER BY d.created_at DESC
      LIMIT $1 OFFSET $2
    `;
        const res = await query(sql, [limit, offset]);

        // Sanitize payload (remove specific sensitive tokens if any logic maps there, currently just returning safe structure)
        // NOTE: In production, consider stripping PII if access is broad.

        return res.rows.map(row => ({
            ...row,
            payload_raw: row.payload_raw
        }));
    }

    static async replay(id: string, mode: 'requeue' | 'process_now' = 'requeue', force: boolean = false, note?: string) {
        // 1. Fetch Item
        const sql = `
      SELECT d.*, r.raw_event_id, r.payload_raw, r.event_type, r.correlation_id, r.status as raw_status
      FROM dlq_events d
      JOIN raw_events r ON d.raw_event_id = r.raw_event_id
      WHERE d.dlq_id = $1 OR d.raw_event_id = $1
    `;
        const res = await query(sql, [id]);

        if (res.rowCount === 0) {
            return { status: 'not_found' };
        }

        const item = res.rows[0];

        // Check if already resolved/processed
        if (!force && item.raw_status === 'processed') {
            return { status: 'skipped_already_processed', correlation_id: item.correlation_id };
        }

        // 2. Requeue
        // Determine Queue based on Event Type
        if (item.event_type === 'WA_INBOUND') {
            // Re-enqueue to inbound
            // We need to pass the same data structure expected by processor
            // Extract needed fields from raw payload if normalization was done... 
            // Actually, we should probably re-run normalization in API or trust what was computed?
            // For simplicity in MVP Replay, we re-inject the rawEventId and let processor re-fetch or use payload.
            // BUT current processor expects 'normalized' object in job data.
            // So we should re-normalize or store normalized data. 
            // FALLBACK: Re-parse payload_raw.

            const { EvolutionNormalizer } = require('./evolution.normalizer'); // Lazy load to avoid circular
            const normalized = EvolutionNormalizer.normalize(item.payload_raw);

            if (!normalized) {
                return { status: 'failed', reason: 'cannot_renormalize' };
            }

            await QueueService.enqueueInbound({
                rawEventId: item.raw_event_id,
                normalized,
                correlationId: item.correlation_id,
                isReplay: true
            });

        } else if (item.event_type === 'CW_OUTBOUND') {
            const body = item.payload_raw;
            const conversationId = body.conversation?.id;
            const messageId = body.id;

            if (!conversationId || !messageId) {
                return { status: 'failed', reason: 'invalid_payload_structure' };
            }

            await QueueService.enqueueOutbound({
                rawEventId: item.raw_event_id,
                conversationId,
                messageId,
                content: body.content,
                inboxId: body.inbox?.id,
                accountId: body.account?.id,
                isReplay: true
            });

        } else {
            return { status: 'failed', reason: 'unknown_event_type' };
        }

        // 3. Update Status
        await query(`UPDATE dlq_events SET status = 'replayed' WHERE dlq_id = $1`, [item.dlq_id]);
        await query(`
      INSERT INTO replay_audit (dlq_id, raw_event_id, note, force, result) 
      VALUES ($1, $2, $3, $4, 'requeued')
    `, [item.dlq_id, item.raw_event_id, note, force]);

        logEvent('dlq_replay_requeued', 'Item re-queued from DLQ', {
            correlation_id: item.correlation_id,
            event_type: item.event_type
        });

        return {
            status: 'requeued',
            correlation_id: item.correlation_id,
            replay_id: uuidv4() // Or use the one from audit insert
        };
    }
}

import { v4 as uuidv4 } from 'uuid';
