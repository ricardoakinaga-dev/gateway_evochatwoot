import { Job } from 'bullmq';
import { query } from '../services/pg';
import { logEvent } from '../services/logger.service';

export const receiptProcessor = async (job: Job) => {
    const { instance, messageId, status, timestamp, correlationId } = job.data;
    const logCtx = { instance, messageId, correlationId, stage: 'worker_receipt_start' };

    try {
        logEvent('worker_receipt_received', 'Processing receipt', logCtx);

        // 1. Update Inbound Status
        // Assuming message_id is PK or Unique
        await query(`
             INSERT INTO message_status_updates (instance, message_id, direction, status, status_at)
             VALUES ($1, $2, 'inbound', $3, to_timestamp($4))
        `, [instance, messageId, status, timestamp]);

        // 2. Also update Outbound Mappings if it exists there (sent keys)
        // Usually receipts are for messages we sent (outbound)
        // But the mapping table 'message_out_mappings' has 'evolution_message_id'. 
        // We match by that.

        await query(`
            UPDATE message_out_mappings
            SET status = $1
            WHERE evolution_message_id = $2
        `, [status, messageId]);

        // 3. Optional: Chatwoot Note (Best Effort)
        // Need to find the conversation via mapping.
        // Skipping complex logic for MVP to avoid "Chatwoot spam" unless explicitly requested by rigorous requirement.
        // Current requirement says "optional: reflect in Chatwoot". We will log it only for now to keep it clean.

        logEvent('worker_receipt_db_ok', 'Receipt stored', logCtx);

    } catch (e: any) {
        logEvent('worker_receipt_db_fail', 'Receipt processing failed', logCtx, e);
        throw e;
    }
};
