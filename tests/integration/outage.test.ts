import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Job } from 'bullmq';
import { requirePg, startFakeEvolution, startFakeChatwoot, uid } from './helpers';
import { query } from '../../src/services/pg';
import { getOutboundIntent, outboundIdempotencyKey } from '../../src/services/idempotency.service';

type AnyJob = Job<Record<string, unknown>>;

async function seedMapping(conversationId: number): Promise<void> {
  await query(
    `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, updated_at, provider)
     VALUES ($1,1,'cvgbot','5511999998888@s.whatsapp.net',NOW(),'evolution-api')
     ON CONFLICT (conversation_id) DO UPDATE SET remote_jid=EXCLUDED.remote_jid`,
    [conversationId],
  );
}

function obJob(conversationId: number, cwId: string): AnyJob {
  return {
    id: uid('job'),
    attemptsMade: 0,
    data: {
      conversationId,
      messageId: cwId,
      content: 'outage test',
      inboxId: 1,
      accountId: 1,
      message_type: 'outgoing',
      correlationId: uid('cid'),
    },
  } as unknown as AnyJob;
}

/** §35: Evolution 500 → uncertain (maybe-sent), no throw, no resend. */
test('outage: Evolution 500 → uncertain, single attempt recorded', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const evo = await startFakeEvolution({ port: 4101, failSends: { times: 10, status: 500 } });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const conversationId = 8000 + Math.floor(Math.random() * 1000);
    const cwId = uid('cw');
    await seedMapping(conversationId);
    const out = (await outboundProcessor(obJob(conversationId, cwId))) as { outcome?: string };
    assert.equal(out.outcome, 'uncertain');
    const key = outboundIdempotencyKey({
      provider: 'evolution-api',
      instance: 'cvgbot',
      conversationId,
      chatwootMessageId: cwId,
    });
    assert.equal((await getOutboundIntent(key))?.status, 'uncertain');
  } finally {
    await evo.close();
  }
});

/** §35: Evolution 400 (provider rejection) → failed + throw (retry may resend safely). */
test('outage: Evolution 400 → failed + throw', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const evo = await startFakeEvolution({ port: 4101, failSends: { times: 10, status: 400 } });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const conversationId = 8100 + Math.floor(Math.random() * 1000);
    const cwId = uid('cw');
    await seedMapping(conversationId);
    await assert.rejects(outboundProcessor(obJob(conversationId, cwId)));
    const key = outboundIdempotencyKey({
      provider: 'evolution-api',
      instance: 'cvgbot',
      conversationId,
      chatwootMessageId: cwId,
    });
    assert.equal((await getOutboundIntent(key))?.status, 'failed');
  } finally {
    await evo.close();
  }
});

/** §35: Evolution 429 → uncertain (throttled request may have been processed). */
test('outage: Evolution 429 → uncertain', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const evo = await startFakeEvolution({ port: 4101, failSends: { times: 10, status: 429 } });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const conversationId = 8200 + Math.floor(Math.random() * 1000);
    const cwId = uid('cw');
    await seedMapping(conversationId);
    const out = (await outboundProcessor(obJob(conversationId, cwId))) as { outcome?: string };
    assert.equal(out.outcome, 'uncertain');
  } finally {
    await evo.close();
  }
});

/** §35: transient then recovery → first uncertain, then a fresh message delivers. */
test('outage: recovery allows new sends (uncertain stays operator-owned)', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const evo = await startFakeEvolution({ port: 4101, failSends: { times: 1, status: 500 } });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const conversationId = 8300 + Math.floor(Math.random() * 1000);
    await seedMapping(conversationId);
    const first = (await outboundProcessor(obJob(conversationId, uid('cw')))) as { outcome?: string };
    assert.equal(first.outcome, 'uncertain');
    const second = (await outboundProcessor(obJob(conversationId, uid('cw')))) as { outcome?: string };
    assert.equal(second.outcome, 'success');
    assert.equal(evo.sends.length, 1);
  } finally {
    await evo.close();
  }
});

/** §34: Chatwoot 500 → inbound throws (retryable), nothing marked processed. */
test('outage: Chatwoot 500 → inbound throws, no durable mark', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const mock = await startFakeChatwoot({
    port: 4112,
    contactId: 9201,
    conversationId: 9201,
    failCreates: { times: 10, status: 500 },
  });
  try {
    const { inboundProcessor } = await import('../../src/processors/inbound.processor');
    const msgId = uid('wamid');
    const job = {
      id: uid('job'),
      attemptsMade: 0,
      data: {
        rawEventId: uid('raw'),
        normalized: {
          instance: 'cvgbot',
          messageId: msgId,
          remoteJid: '5511999990001@s.whatsapp.net',
          text: 'hi',
          type: 'text',
          pushName: 'T',
        },
        correlationId: uid('cid'),
      },
    } as unknown as Job<{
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
    await assert.rejects(inboundProcessor(job));
    const row = await query(`SELECT chatwoot_message_id FROM inbound_processed WHERE provider_message_id=$1`, [msgId]);
    assert.equal(row.rowCount, 0, 'failed attempt must not leave a processed mark');
  } finally {
    await mock.close();
  }
});
