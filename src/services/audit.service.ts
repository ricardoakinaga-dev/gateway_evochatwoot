import { v4 as uuidv4 } from 'uuid';
import { query } from './pg';

export interface RawEvent {
    raw_event_id: string;
    provider: string;
    event_type: string;
    instance?: string;
    message_id?: string;
    remote_jid?: string;
    payload_raw: any;
    correlation_id: string;
    status: 'received' | 'duplicate' | 'enqueued' | 'processed' | 'failed' | 'ignored';
    attempts?: number;
    last_error?: any;
}

export class AuditService {
    static async createEvent(event: Partial<RawEvent>): Promise<string> {
        const id = event.raw_event_id || uuidv4();
        const sql = `
      INSERT INTO raw_events 
      (raw_event_id, provider, event_type, instance, message_id, remote_jid, payload_raw, correlation_id, status, attempts, last_error)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING raw_event_id
    `;
        const values = [
            id,
            event.provider,
            event.event_type,
            event.instance || null,
            event.message_id || null,
            event.remote_jid || null,
            JSON.stringify(event.payload_raw),
            event.correlation_id,
            event.status || 'received',
            event.attempts || 0,
            event.last_error ? JSON.stringify(event.last_error) : null
        ];

        await query(sql, values);
        return id;
    }

    static async updateStatus(id: string, status: string, error?: any) {
        const sql = `
      UPDATE raw_events 
      SET status = $2, 
          last_error = $3,
          processed_at = CASE WHEN $2 IN ('processed', 'failed', 'ignored', 'duplicate') THEN NOW() ELSE processed_at END
      WHERE raw_event_id = $1
    `;
        await query(sql, [id, status, error ? JSON.stringify(error) : null]);
    }

    static async failEvent(id: string, error?: any) {
        const sql = `
            UPDATE raw_events
            SET status = 'failed',
                last_error = $2,
                attempts = attempts + 1,
                last_attempt_at = NOW(),
                updated_at = NOW()
            WHERE raw_event_id = $1
        `;
        await query(sql, [id, error ? JSON.stringify(error) : null]);
    }
}
