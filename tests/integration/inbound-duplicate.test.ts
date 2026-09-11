import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';
import { requirePg, startFakeChatwoot, uid } from './helpers';
import { query } from '../../src/services/pg';

/**
 * §6/§19 processor level (real PG + realistic Chatwoot mock, no Redis needed
 * on the text path): 10 simultaneous first inbound messages for the same
 * unknown contact → one contact flow, one mapped conversation, 10 processed
 * outcomes, exactly ONE effective Chatwoot message.
 */
test('inbound: 10 concurrent first-messages → one Chatwoot message', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const mock = await startFakeChatwoot({ port: 4112, contactId: 9001, conversationId: 9001 });
  try {
    const { inboundProcessor } = await import('../../src/processors/inbound.processor');
    const msgId = uid('wamid');
    const remoteJid = `55119${String(Math.floor(Math.random() * 9_000_000) + 1_000_000)}@s.whatsapp.net`;
    const mkJob = (i: number) =>
      ({
        id: `job-${i}`,
        attemptsMade: 0,
        data: {
          rawEventId: uid('raw'),
          normalized: {
            instance: 'cvgbot',
            messageId: msgId,
            remoteJid,
            text: `hello ${i}`,
            type: 'text',
            pushName: 'T',
          },
          correlationId: uid('cid'),
        },
      }) as unknown as Job<{
        rawEventId: string;
        normalized: {
          instance: string;
          messageId: string;
          remoteJid: string;
          text: string;
          type: string;
          pushName: string;
        };
        correlationId: string;
      }>;
    // Seed durable rows so AuditService updates succeed (FK-free, but keeps audit coherent).
    for (let i = 0; i < 10; i++) {
      await query(
        `INSERT INTO raw_events (raw_event_id, provider, event_type, instance, message_id, remote_jid, payload_raw, correlation_id, status)
         VALUES ($1,'evolution-api','WA_INBOUND','cvgbot',$2,$3,'{}',$4,'received')`,
        [`job-${i}-raw-${msgId}`, msgId, remoteJid, uid('cid')],
      );
    }
    const jobs = Array.from({ length: 10 }, (_, i) => {
      const j = mkJob(i);
      (j.data as { rawEventId: string }).rawEventId = `job-${i}-raw-${msgId}`;
      return inboundProcessor(j);
    });
    const outcomes = await Promise.all(jobs);
    assert.equal(mock.creates.length, 1, `expected 1 Chatwoot create, got ${mock.creates.length}`);
    for (const o of outcomes) {
      assert.ok(
        (o as { outcome?: string }).outcome === 'success' || (o as { outcome?: string }).outcome === 'reconciled',
        `unexpected outcome ${JSON.stringify(o)}`,
      );
    }
    const mapped = await query(`SELECT chatwoot_message_id FROM inbound_processed WHERE provider_message_id=$1`, [
      msgId,
    ]);
    assert.equal(mapped.rowCount, 1);
    assert.ok(Number((mapped.rows[0] as { chatwoot_message_id: number }).chatwoot_message_id) > 0);
    const convs = await query(`SELECT conversation_id FROM conversation_mappings WHERE remote_jid=$1 AND inbox_id=1`, [
      remoteJid,
    ]);
    assert.equal(convs.rowCount, 1, 'expected exactly one mapped conversation');
  } finally {
    await mock.close();
  }
});
