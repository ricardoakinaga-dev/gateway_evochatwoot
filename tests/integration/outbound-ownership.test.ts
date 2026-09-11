import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';
import { requirePg, startFakeEvolution, uid } from './helpers';
import { query } from '../../src/services/pg';
import { outboundIdempotencyKey } from '../../src/services/idempotency.service';

/**
 * §8 processor level (real PG + realistic Evolution mock): the same Chatwoot
 * outgoing message processed by 5 concurrent workers → maximum one provider
 * send, intent ends sent with the provider message id.
 */
test('outbound: 5 concurrent workers → one Evolution send', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const evo = await startFakeEvolution({ port: 4101 });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const conversationId = 6000 + Math.floor(Math.random() * 1000);
    const cwId = uid('cw');
    await query(
      `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, updated_at, provider)
       VALUES ($1,1,'cvgbot','5511999998888@s.whatsapp.net',NOW(),'evolution-api')
       ON CONFLICT (conversation_id) DO UPDATE SET remote_jid=EXCLUDED.remote_jid`,
      [conversationId],
    );
    const mkJob = (i: number) =>
      ({
        id: `ob-${i}-${cwId}`,
        attemptsMade: 0,
        data: {
          conversationId,
          messageId: cwId,
          content: 'hello from agent',
          inboxId: 1,
          accountId: 1,
          message_type: 'outgoing',
          correlationId: uid('cid'),
        },
      }) as unknown as Job<Record<string, unknown>>;
    const outcomes = await Promise.all(Array.from({ length: 5 }, (_, i) => outboundProcessor(mkJob(i))));
    assert.equal(evo.sends.length, 1, `expected 1 Evolution send, got ${evo.sends.length}`);
    const success = outcomes.filter((o) => (o as { outcome?: string }).outcome === 'success');
    assert.equal(success.length, 1);
    const key = outboundIdempotencyKey({
      provider: 'evolution-api',
      instance: 'cvgbot',
      conversationId,
      chatwootMessageId: cwId,
    });
    const row = await query(`SELECT status, provider_message_id FROM outbound_intents WHERE idempotency_key=$1`, [key]);
    assert.equal((row.rows[0] as { status: string }).status, 'sent');
    assert.ok(((row.rows[0] as { provider_message_id: string }).provider_message_id ?? '').startsWith('WAMID-TEST-'));
  } finally {
    await evo.close();
  }
});
