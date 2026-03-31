import pino from 'pino';
import { config } from '../config';

export const logger = pino({
    level: config.logLevel,
    base: {
        env: config.env,
        service: 'cvg-gateway',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
        level: (label) => {
            return { level: label.toUpperCase() };
        },
    },
});

export type LogStage =
    | 'api_receive' | 'api_auth_ok' | 'api_auth_fail' | 'api_filter_ignored'
    | 'api_dedupe_hit' | 'api_dedupe_miss' | 'api_raw_event_saved'
    | 'api_enqueue_ok' | 'api_enqueue_fail'
    | 'worker_job_received'
    | 'worker_resolve_mapping_ok' | 'worker_resolve_mapping_fail'
    | 'worker_chatwoot_contact_ok' | 'worker_chatwoot_contact_fail'
    | 'worker_chatwoot_conversation_ok' | 'worker_chatwoot_conversation_fail'
    | 'worker_chatwoot_message_ok' | 'worker_chatwoot_message_fail'
    | 'worker_evolution_send_ok' | 'worker_evolution_send_fail'
    | 'worker_db_mapping_ok' | 'worker_db_mapping_fail'
    | 'worker_retry_scheduled' | 'worker_dlq_written'
    | 'dlq_list' | 'dlq_replay_requested' | 'dlq_replay_requeued' | 'dlq_replay_skipped' | 'dlq_replay_failed'
    | 'worker_media_detected' | 'worker_media_download_ok' | 'worker_media_download_fail'
    | 'worker_media_store_ok' | 'worker_media_store_fail' | 'worker_media_attach_ok' | 'worker_media_attach_fail'
    | 'worker_receipt_received' | 'worker_receipt_db_ok' | 'worker_receipt_db_fail'
    | 'worker_receipt_chatwoot_note_ok' | 'worker_receipt_chatwoot_note_fail'
    | 'monitor_run' | 'monitor_state_change' | 'monitor_fail';

export interface LogContext {
    correlation_id?: string;
    event_type?: string;
    direction?: 'inbound' | 'outbound';
    instance?: string;
    remoteJid?: string;
    messageId?: string;
    conversationId?: number | string;
    chatwoot_message_id?: number | string;
    outcome?: string;
    latency_ms?: number;
    attempts?: number;
    error_code?: string;
    [key: string]: any;
}

export const logEvent = (stage: LogStage, message: string, context?: LogContext, error?: any) => {
    const logObj = { ...context, stage };
    if (error) {
        logger.error({ ...logObj, err: error }, message);
    } else {
        logger.info(logObj, message);
    }
};
