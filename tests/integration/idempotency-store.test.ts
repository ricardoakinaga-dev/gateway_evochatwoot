import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { requirePg, uid } from './helpers';
import {
  claimInbound,
  findInboundProcessed,
  markInboundProcessed,
  createOutboundIntent,
  getOutboundIntent,
  claimOutboundIntent,
  markOutboundSending,
  markProviderAccepted,
  completeOutboundIntent,
  failOutboundIntent,
  markOutboundUncertain,
  tryClaimKey,
  outboundIdempotencyKey,
} from '../../src/services/idempotency.service';

/** §5: atomic INSERT…RETURNING — 50 concurrent claims, exactly one winner. */
test('idempotency: 50 concurrent claimInbound → exactly one true', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const id = uid('msg');
  const results = await Promise.all(
    Array.from({ length: 50 }, () => claimInbound({ provider: 'evolution-api', instance: 'cvgbot', messageId: id })),
  );
  assert.equal(results.filter(Boolean).length, 1);
});

/** §5: no timing heuristic — a second claim after completion is still false. */
test('idempotency: claim stays false after markInboundProcessed', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const id = uid('msg');
  assert.equal(await claimInbound({ provider: 'evolution-api', instance: 'cvgbot', messageId: id }), true);
  await markInboundProcessed({ provider: 'evolution-api', instance: 'cvgbot', messageId: id, chatwootMessageId: 1 });
  assert.equal(await claimInbound({ provider: 'evolution-api', instance: 'cvgbot', messageId: id }), false);
  const found = await findInboundProcessed({ provider: 'evolution-api', instance: 'cvgbot', messageId: id });
  assert.equal(found?.chatwoot_message_id, 1);
});

/** §7/§8: 20 concurrent intent claims → exactly one winner. */
test('idempotency: 20 concurrent claimOutboundIntent → exactly one true', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const key = outboundIdempotencyKey({
    provider: 'evolution-api',
    instance: 'cvgbot',
    conversationId: 1,
    chatwootMessageId: uid('cw'),
  });
  await createOutboundIntent({
    idempotencyKey: key,
    provider: 'evolution-api',
    instance: 'cvgbot',
    toRemoteJid: '5511999998888@s.whatsapp.net',
    kind: 'text',
    payloadHash: 'abc',
  });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => claimOutboundIntent(key, `w${i}`)));
  assert.equal(results.filter(Boolean).length, 1);
});

/** §9: full intent lifecycle transitions persist in order. */
test('idempotency: intent lifecycle claimed → sending → provider_accepted → sent', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const key = outboundIdempotencyKey({
    provider: 'evolution-api',
    instance: 'cvgbot',
    conversationId: 2,
    chatwootMessageId: uid('cw'),
  });
  assert.equal(
    await createOutboundIntent({
      idempotencyKey: key,
      provider: 'evolution-api',
      instance: 'cvgbot',
      toRemoteJid: '5511999998888@s.whatsapp.net',
      kind: 'text',
      payloadHash: 'abc',
    }),
    'created',
  );
  assert.equal(await claimOutboundIntent(key, 'w1'), true);
  assert.equal(await claimOutboundIntent(key, 'w2'), false); // sending states never auto-claimed
  assert.equal(await markOutboundSending(key), true);
  assert.equal(await markOutboundSending(key), false); // second sending transition refused
  assert.equal(await markProviderAccepted(key, 'WAMID-1'), true);
  await completeOutboundIntent(key, 'WAMID-1');
  const done = await getOutboundIntent(key);
  assert.equal(done?.status, 'sent');
  assert.equal(done?.provider_message_id, 'WAMID-1');
});

/** §10: uncertain is terminal for automation and visible. */
test('idempotency: uncertain branch persists reason and blocks reclaim', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const key = outboundIdempotencyKey({
    provider: 'evolution-api',
    instance: 'cvgbot',
    conversationId: 3,
    chatwootMessageId: uid('cw'),
  });
  await createOutboundIntent({
    idempotencyKey: key,
    provider: 'evolution-api',
    instance: 'cvgbot',
    toRemoteJid: '5511999998888@s.whatsapp.net',
    kind: 'text',
    payloadHash: 'abc',
  });
  await claimOutboundIntent(key, 'w1');
  await markOutboundSending(key);
  await markOutboundUncertain(key, 'test ambiguous');
  const cur = await getOutboundIntent(key);
  assert.equal(cur?.status, 'uncertain');
  assert.equal(await claimOutboundIntent(key, 'w2'), false);
});

/** failed → reclaim is legal (provably unsent states only). */
test('idempotency: failed intent can be reclaimed', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const key = outboundIdempotencyKey({
    provider: 'evolution-api',
    instance: 'cvgbot',
    conversationId: 4,
    chatwootMessageId: uid('cw'),
  });
  await createOutboundIntent({
    idempotencyKey: key,
    provider: 'evolution-api',
    instance: 'cvgbot',
    toRemoteJid: '5511999998888@s.whatsapp.net',
    kind: 'text',
    payloadHash: 'abc',
  });
  await claimOutboundIntent(key, 'w1');
  await failOutboundIntent(key, { message: 'pre-send boom' });
  assert.equal((await getOutboundIntent(key))?.status, 'failed');
  assert.equal(await claimOutboundIntent(key, 'w2'), true);
});

/** Generic guards: duplicate tryClaimKey → single winner. */
test('idempotency: 10 concurrent tryClaimKey → exactly one true', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const k = `test:${uid('k')}`;
  const results = await Promise.all(Array.from({ length: 10 }, () => tryClaimKey(k, 'test', 3600)));
  assert.equal(results.filter(Boolean).length, 1);
});
