import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isLegalOutboundTransition,
  assertOutboundTransition,
  classifySendError,
  decideStaleIntent,
  RECONCILE_DEFAULTS,
  type OutboundIntentStatus,
} from '../../src/domain/intent';

test('intent: happy path pending → claimed → sending → provider_accepted → sent', () => {
  const path: Array<[OutboundIntentStatus, OutboundIntentStatus]> = [
    ['pending', 'claimed'],
    ['claimed', 'sending'],
    ['sending', 'provider_accepted'],
    ['provider_accepted', 'sent'],
  ];
  for (const [from, to] of path) assert.equal(isLegalOutboundTransition(from, to), true);
});

test('intent: failure branches only from provably-unsent or rejected states', () => {
  assert.equal(isLegalOutboundTransition('pending', 'failed'), true);
  assert.equal(isLegalOutboundTransition('claimed', 'failed'), true);
  assert.equal(isLegalOutboundTransition('sending', 'failed'), true); // provider REJECTED only (call-site enforced)
  assert.equal(isLegalOutboundTransition('provider_accepted', 'failed'), true);
  assert.equal(isLegalOutboundTransition('sent', 'failed'), false);
  assert.equal(isLegalOutboundTransition('uncertain', 'failed'), false);
});

test('intent: uncertain is terminal for automation, operator-only exit', () => {
  assert.equal(isLegalOutboundTransition('sending', 'uncertain'), true);
  assert.equal(isLegalOutboundTransition('provider_accepted', 'uncertain'), true);
  assert.equal(isLegalOutboundTransition('claimed', 'uncertain'), false); // claimed never sent → failed/pending only
  assert.equal(isLegalOutboundTransition('uncertain', 'pending'), true); // operator requeue
  assert.equal(isLegalOutboundTransition('uncertain', 'claimed'), false); // no direct reclaim
  assert.equal(isLegalOutboundTransition('uncertain', 'sent'), false);
  assert.equal(isLegalOutboundTransition('failed', 'claimed'), true); // retry reclaim (provably unsent)
  assert.equal(isLegalOutboundTransition('sending', 'claimed'), false);
  assert.equal(isLegalOutboundTransition('sent', 'pending'), false);
});

test('intent: assertOutboundTransition throws on illegal moves (mutation killer)', () => {
  assert.throws(() => assertOutboundTransition('sent', 'failed'), /ERR_ILLEGAL_INTENT_TRANSITION/);
  assert.throws(() => assertOutboundTransition('uncertain', 'claimed'), /ERR_ILLEGAL_INTENT_TRANSITION/);
  assert.doesNotThrow(() => assertOutboundTransition('pending', 'claimed'));
});

test('classifySendError: provider rejections and pre-flight failures are not-sent', () => {
  assert.equal(classifySendError({ response: { status: 400 } }), 'not-sent');
  assert.equal(classifySendError({ response: { status: 401 } }), 'not-sent');
  assert.equal(classifySendError({ response: { status: 404 } }), 'not-sent');
  assert.equal(classifySendError({ response: { status: 422 } }), 'not-sent');
  assert.equal(classifySendError({ code: 'ENOTFOUND' }), 'not-sent');
  assert.equal(classifySendError({ code: 'ECONNREFUSED' }), 'not-sent');
  assert.equal(classifySendError({ code: 'EAI_AGAIN' }), 'not-sent');
});

test('classifySendError: ambiguous outcomes are maybe-sent (conservative)', () => {
  assert.equal(classifySendError({ code: 'ETIMEDOUT', isAxiosError: true }), 'maybe-sent');
  assert.equal(classifySendError({ code: 'ECONNRESET', isAxiosError: true }), 'maybe-sent');
  assert.equal(classifySendError({ code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded' }), 'maybe-sent');
  assert.equal(classifySendError({ response: { status: 500 } }), 'maybe-sent');
  assert.equal(classifySendError({ response: { status: 502 } }), 'maybe-sent');
  assert.equal(classifySendError({ response: { status: 429 } }), 'maybe-sent'); // accepted-then-throttled is possible
  assert.equal(classifySendError(new Error('socket hang up')), 'maybe-sent');
  assert.equal(classifySendError({}), 'maybe-sent'); // unknown → conservative
  assert.equal(classifySendError(null), 'maybe-sent');
});

test('decideStaleIntent: claimed stale resets, sending stale goes uncertain', () => {
  const now = Date.now();
  const old = now - RECONCILE_DEFAULTS.staleClaimedMs - 1000;
  assert.deepEqual(
    decideStaleIntent({ status: 'claimed', updatedAtMs: old, nowMs: now, providerMessageId: null, attempts: 1 }).action,
    'reset-pending',
  );
  assert.deepEqual(
    decideStaleIntent({
      status: 'sending',
      updatedAtMs: now - RECONCILE_DEFAULTS.staleSendingMs - 1000,
      nowMs: now,
      providerMessageId: null,
      attempts: 1,
    }).action,
    'mark-uncertain',
  );
  assert.deepEqual(
    decideStaleIntent({
      status: 'provider_accepted',
      updatedAtMs: now - RECONCILE_DEFAULTS.staleAcceptedMs - 1000,
      nowMs: now,
      providerMessageId: 'WAMID123',
      attempts: 1,
    }).action,
    'finalize-sent',
  );
  assert.deepEqual(
    decideStaleIntent({
      status: 'provider_accepted',
      updatedAtMs: now - RECONCILE_DEFAULTS.staleAcceptedMs - 1000,
      nowMs: now,
      providerMessageId: null,
      attempts: 1,
    }).action,
    'mark-uncertain',
  );
});

test('decideStaleIntent: fresh intents are left alone (mutation killer on thresholds)', () => {
  const now = Date.now();
  for (const status of ['claimed', 'sending', 'provider_accepted'] as const) {
    const d = decideStaleIntent({ status, updatedAtMs: now - 1000, nowMs: now, providerMessageId: 'X', attempts: 1 });
    assert.equal(d.action, 'leave', status);
  }
  const sent = decideStaleIntent({ status: 'sent', updatedAtMs: 0, nowMs: now, providerMessageId: 'X', attempts: 1 });
  assert.equal(sent.action, 'leave');
});
