import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';
import { requirePg, startFakeEvolution, startFakeChatwoot, uid } from './helpers';
import { query } from '../../src/services/pg';
import { getOutboundIntent, outboundIdempotencyKey } from '../../src/services/idempotency.service';

/**
 * §30 crash-injection suite (fault hooks armed per-attempt, real PG + mocks).
 * Each fault simulates a crash at that exact step; the retry must converge
 * without uncontrolled duplicate side effects.
 */
type AnyJob = Job<Record<string, unknown>>;

function obJob(conversationId: number, cwId: string, i: number): AnyJob {
  return {
    id: `crash-ob-${i}-${cwId}`,
    attemptsMade: 0,
    data: {
      conversationId,
      messageId: cwId,
      content: 'crash test',
      inboxId: 1,
      accountId: 1,
      message_type: 'outgoing',
      correlationId: uid('cid'),
    },
  } as unknown as AnyJob;
}

async function withFaults<T>(points: string, fn: () => Promise<T>): Promise<T> {
  process.env.GATEWAY_FAULTS = points;
  try {
    return await fn();
  } finally {
    delete process.env.GATEWAY_FAULTS;
  }
}

test('crash: fault after provider send → uncertain, exactly one send, no resend on retry', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const evo = await startFakeEvolution({ port: 4101 });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const conversationId = 7000 + Math.floor(Math.random() * 1000);
    const cwId = uid('cw');
    await query(
      `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, updated_at, provider)
       VALUES ($1,1,'cvgbot','5511999998888@s.whatsapp.net',NOW(),'evolution-api')
       ON CONFLICT (conversation_id) DO UPDATE SET remote_jid=EXCLUDED.remote_jid`,
      [conversationId],
    );
    const first = (await withFaults('outbound:after-send', () =>
      outboundProcessor(obJob(conversationId, cwId, 0)),
    )) as {
      outcome?: string;
    };
    assert.equal(first.outcome, 'uncertain');
    assert.equal(evo.sends.length, 1);
    const key = outboundIdempotencyKey({
      provider: 'evolution-api',
      instance: 'cvgbot',
      conversationId,
      chatwootMessageId: cwId,
    });
    assert.equal((await getOutboundIntent(key))?.status, 'uncertain');
    // Retry must NOT resend.
    const retryJob = obJob(conversationId, cwId, 1);
    (retryJob as unknown as { attemptsMade: number }).attemptsMade = 1;
    const second = (await outboundProcessor(retryJob)) as { outcome?: string };
    assert.equal(second.outcome, 'uncertain');
    assert.equal(evo.sends.length, 1, 'retry must not resend an uncertain intent');
  } finally {
    await evo.close();
  }
});

test('crash: fault before send → failed + throw (safe to retry, provider rejected nothing)', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const evo = await startFakeEvolution({ port: 4101 });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const conversationId = 7100 + Math.floor(Math.random() * 1000);
    const cwId = uid('cw');
    await query(
      `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, updated_at, provider)
       VALUES ($1,1,'cvgbot','5511999998888@s.whatsapp.net',NOW(),'evolution-api')
       ON CONFLICT (conversation_id) DO UPDATE SET remote_jid=EXCLUDED.remote_jid`,
      [conversationId],
    );
    await assert.rejects(
      withFaults('outbound:before-send', () => outboundProcessor(obJob(conversationId, cwId, 0))),
      /ERR_FAULT_INJECTED/,
    );
    assert.equal(evo.sends.length, 0);
    const key = outboundIdempotencyKey({
      provider: 'evolution-api',
      instance: 'cvgbot',
      conversationId,
      chatwootMessageId: cwId,
    });
    assert.equal((await getOutboundIntent(key))?.status, 'failed');
    // Retry reclaims from failed and delivers exactly once.
    const ok = (await outboundProcessor(obJob(conversationId, cwId, 1))) as { outcome?: string };
    assert.equal(ok.outcome, 'success');
    assert.equal(evo.sends.length, 1);
  } finally {
    await evo.close();
  }
});

test('crash: fault after Chatwoot create → retry reconciles, one message', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const mock = await startFakeChatwoot({ port: 4112, contactId: 9101, conversationId: 9101 });
  try {
    const { inboundProcessor } = await import('../../src/processors/inbound.processor');
    const msgId = uid('wamid');
    const remoteJid = `55118${String(Math.floor(Math.random() * 90_000_000) + 10_000_000)}@s.whatsapp.net`;
    const mkJob = (attemptsMade: number) =>
      ({
        id: uid('job'),
        attemptsMade,
        data: {
          rawEventId: uid('raw'),
          normalized: { instance: 'cvgbot', messageId: msgId, remoteJid, text: 'hi', type: 'text', pushName: 'T' },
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
    await query(
      `INSERT INTO raw_events (raw_event_id, provider, event_type, instance, message_id, remote_jid, payload_raw, correlation_id, status)
       VALUES ($1,'evolution-api','WA_INBOUND','cvgbot',$2,$3,'{}',$4,'received')`,
      [uid('raw0'), msgId, remoteJid, uid('cid')],
    );
    await assert.rejects(
      withFaults('inbound:after-chatwoot-create', () => inboundProcessor(mkJob(0))),
      /ERR_FAULT_INJECTED/,
    );
    // Mock recorded the create and serves it on GET; retry must reconcile via original_message_id.
    const retry = mkJob(1);
    const created = mock.creates[0];
    assert.ok(created, 'first attempt must have created');
    const out = (await inboundProcessor(retry)) as { outcome?: string };
    assert.equal(out.outcome, 'reconciled_chatwoot');
    assert.equal(mock.creates.length, 1, 'retry must not create a second message');
  } finally {
    await mock.close();
  }
});
