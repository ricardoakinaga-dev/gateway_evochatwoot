import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeEvolution, uid } from './helpers';
import { pingRedis } from '../../src/services/queue.service';

/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Fail-closed proofs WITHOUT live infra (§4, §33): the database access layer
 * is sabotaged (query always throws) and every idempotency function plus the
 * outbound processor must REJECT — never resolve ownership — while the
 * provider mock records zero sends. Also proves Redis-DOWN reports down.
 */
const pgMod = require('../../src/services/pg') as {
  query: (...args: never[]) => Promise<never>;
};

async function withBrokenDb<T>(fn: () => Promise<T>): Promise<T> {
  const orig = pgMod.query;
  pgMod.query = (async (): Promise<never> => {
    throw new Error('ERR_SIM_DB_DOWN');
  }) as (...args: never[]) => Promise<never>;
  try {
    return await fn();
  } finally {
    pgMod.query = orig;
  }
}

test('fail-closed: claimInbound throws on DB failure (never true)', async () => {
  const { claimInbound } = await import('../../src/services/idempotency.service');
  await assert.rejects(
    withBrokenDb(() => claimInbound({ provider: 'p', instance: 'i', messageId: uid('m') })),
    /ERR_SIM_DB_DOWN/,
  );
});

test('fail-closed: outbound intent fns throw on DB failure', async () => {
  const svc = await import('../../src/services/idempotency.service');
  const key = 'ob:testkey';
  await assert.rejects(
    withBrokenDb(() =>
      svc.createOutboundIntent({
        idempotencyKey: key,
        provider: 'p',
        instance: 'i',
        toRemoteJid: '1@x',
        kind: 'text',
        payloadHash: 'h',
      }),
    ),
    /ERR_SIM_DB_DOWN/,
  );
  await assert.rejects(
    withBrokenDb(() => svc.getOutboundIntent(key)),
    /ERR_SIM_DB_DOWN/,
  );
  await assert.rejects(
    withBrokenDb(() => svc.claimOutboundIntent(key, 'w')),
    /ERR_SIM_DB_DOWN/,
  );
  await assert.rejects(
    withBrokenDb(() => svc.markOutboundSending(key)),
    /ERR_SIM_DB_DOWN/,
  );
  await assert.rejects(
    withBrokenDb(() => svc.markProviderAccepted(key, 'w')),
    /ERR_SIM_DB_DOWN/,
  );
  await assert.rejects(
    withBrokenDb(() => svc.completeOutboundIntent(key, 'w')),
    /ERR_SIM_DB_DOWN/,
  );
  await assert.rejects(
    withBrokenDb(() => svc.tryClaimKey('k', 'o', 60)),
    /ERR_SIM_DB_DOWN/,
  );
  await assert.rejects(
    withBrokenDb(() => svc.findInboundProcessed({ provider: 'p', instance: 'i', messageId: 'm' })),
    /ERR_SIM_DB_DOWN/,
  );
});

test('fail-closed: outbound processor throws before any provider send when DB is down', async () => {
  const evo = await startFakeEvolution({ port: 4101 });
  try {
    const { outboundProcessor } = await import('../../src/processors/outbound.processor');
    const job = {
      id: uid('job'),
      attemptsMade: 0,
      data: {
        conversationId: 999001,
        messageId: uid('cw'),
        content: 'must never send',
        inboxId: 1,
        accountId: 1,
        message_type: 'outgoing',
        correlationId: uid('cid'),
      },
    } as unknown as Parameters<typeof outboundProcessor>[0];
    await assert.rejects(
      withBrokenDb(() => outboundProcessor(job)),
      /ERR_SIM_DB_DOWN/,
    );
    assert.equal(evo.sends.length, 0, 'no provider send without proven intent ownership');
  } finally {
    await evo.close();
  }
});

test('fail-closed: pingRedis reports DOWN for unreachable Redis (readiness signal)', async () => {
  const r = await pingRedis(2000, 'redis://127.0.0.1:9');
  assert.equal(r.ok, false);
  assert.ok((r.error ?? '').length > 0);
});
