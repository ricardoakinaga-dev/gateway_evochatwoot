/**
 * Audit/event store. Raw events are append-only evidence — never mutated in
 * content, only terminal-state columns advance. Secrets are NEVER persisted
 * in diagnostic columns (see security/redaction).
 */
import { v4 as uuidv4 } from 'uuid';
import { query } from './pg';
import { redactObject, safeErrorSummary } from '../security/redaction';

export interface RawEvent {
  raw_event_id: string;
  provider: string;
  event_type: string;
  instance?: string;
  message_id?: string;
  remote_jid?: string;
  payload_raw: unknown;
  correlation_id: string;
  status: string;
  attempts?: number;
  last_error?: unknown;
  direction?: 'inbound' | 'outbound';
  dedupe_key?: string;
  provider_instance_id?: string;
  provider_message_id?: string;
}

export type EventStatus = 'received' | 'duplicate' | 'enqueued' | 'processed' | 'failed' | 'ignored';

export class AuditService {
  static async createEvent(event: Partial<RawEvent> & { provider: string; event_type: string }): Promise<string> {
    const id = event.raw_event_id || uuidv4();
    // Persist raw payload but strip transport secrets if ever present.
    const safePayload = redactObject(event.payload_raw, { pii: false });
    const inserted = await query(
      `INSERT INTO raw_events
       (raw_event_id, provider, event_type, instance, message_id, remote_jid, payload_raw,
        correlation_id, status, attempts, last_error,
        provider_instance_id, provider_message_id, direction, dedupe_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT DO NOTHING
       RETURNING raw_event_id`,
      [
        id,
        event.provider,
        event.event_type,
        event.instance || null,
        event.message_id || null,
        event.remote_jid || null,
        JSON.stringify(safePayload),
        event.correlation_id,
        event.status || 'received',
        event.attempts || 0,
        event.last_error ? JSON.stringify(redactObject(event.last_error)) : null,
        (event as Record<string, unknown>)['provider_instance_id'] ?? event.instance ?? null,
        (event as Record<string, unknown>)['provider_message_id'] ?? event.message_id ?? null,
        (event as Record<string, unknown>)['direction'] ?? null,
        (event as Record<string, unknown>)['dedupe_key'] ?? null,
      ],
    );
    if ((inserted.rowCount ?? 0) > 0) return String(inserted.rows[0].raw_event_id);

    // A provider retry reuses the original audit row. Callers' durable claims
    // decide whether work is enqueued; the original terminal status is kept.
    const existing = await query(
      `SELECT raw_event_id FROM raw_events
       WHERE (provider=$1 AND provider_instance_id=$2 AND provider_message_id=$3)
          OR ($4::varchar IS NOT NULL AND dedupe_key=$4)
       LIMIT 1`,
      [
        event.provider,
        (event as Record<string, unknown>)['provider_instance_id'] ?? event.instance ?? null,
        (event as Record<string, unknown>)['provider_message_id'] ?? event.message_id ?? null,
        (event as Record<string, unknown>)['dedupe_key'] ?? null,
      ],
    );
    if ((existing.rowCount ?? 0) > 0) return String(existing.rows[0].raw_event_id);
    throw new Error('ERR_AUDIT_EVENT_NOT_PERSISTED');
  }

  static async updateStatus(id: string, status: EventStatus | string, error?: unknown): Promise<void> {
    await query(
      `UPDATE raw_events
       SET status = $2::text,
           last_error = $3,
           updated_at = NOW(),
           processed_at = CASE WHEN $2::text IN ('processed','failed','ignored','duplicate') THEN NOW() ELSE processed_at END
       WHERE raw_event_id = $1`,
      [id, status, error ? JSON.stringify(redactObject(safeErrorSummary(error))) : null],
    );
  }

  static async failEvent(id: string, error?: unknown): Promise<void> {
    await query(
      `UPDATE raw_events
       SET status = 'failed',
           last_error = $2,
           attempts = attempts + 1,
           last_attempt_at = NOW(),
           updated_at = NOW()
       WHERE raw_event_id = $1`,
      [id, error ? JSON.stringify(redactObject(safeErrorSummary(error))) : null],
    );
  }

  static async findByCorrelation(correlationId: string): Promise<RawEvent[]> {
    const res = await query(`SELECT * FROM raw_events WHERE correlation_id = $1 ORDER BY received_at`, [correlationId]);
    return res.rows as RawEvent[];
  }
}
