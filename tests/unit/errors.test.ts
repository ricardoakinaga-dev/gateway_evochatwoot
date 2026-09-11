import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GatewayError,
  classifyProviderError,
  retryDelayMs,
  isReceiptProgress,
  toCanonicalReceiptStatus,
} from '../../src/domain/errors';
import { isLegalMessageTransition, isLegalMediaTransition } from '../../src/domain/canonical';

test('GatewayError carries taxonomy + retryability', () => {
  const e = new GatewayError('VALIDATION', 'VALIDATION_ERROR', 400, 'bad');
  assert.equal(e.retryable, false);
  const t = new GatewayError('TRANSIENT', 'PROVIDER_ERROR', 502, 'boom');
  assert.equal(t.retryable, true);
});

test('classifyProviderError maps HTTP + network shapes', () => {
  assert.deepEqual(classifyProviderError({ response: { status: 400 } }), {
    category: 'PERMANENT',
    retryable: false,
    statusCode: 400,
  });
  assert.deepEqual(classifyProviderError({ response: { status: 404 } }), {
    category: 'PERMANENT',
    retryable: false,
    statusCode: 404,
  });
  assert.deepEqual(classifyProviderError({ response: { status: 401 } }), {
    category: 'AUTHENTICATION',
    retryable: false,
    statusCode: 401,
  });
  assert.deepEqual(classifyProviderError({ response: { status: 429 } }), {
    category: 'RATE_LIMIT',
    retryable: true,
    statusCode: 429,
  });
  assert.deepEqual(classifyProviderError({ response: { status: 503 } }), {
    category: 'DEPENDENCY',
    retryable: true,
    statusCode: 503,
  });
  assert.equal(classifyProviderError({ code: 'ECONNREFUSED' }).retryable, true);
  assert.equal(classifyProviderError({ code: 'ETIMEDOUT' }).category, 'TRANSIENT');
  assert.equal(classifyProviderError(new Error('weird')).category, 'UNKNOWN');
  const gw = new GatewayError('RATE_LIMIT', 'PROVIDER_ERROR', 429, 'rl');
  assert.equal(classifyProviderError(gw).category, 'RATE_LIMIT');
});

test('retryDelayMs grows exponentially within cap + jitter', () => {
  const d1 = retryDelayMs(1, 500, 60_000);
  const d5 = retryDelayMs(5, 500, 60_000);
  assert.ok(d1 >= 500 && d1 <= 625, `d1=${d1}`);
  assert.ok(d5 > d1, `d5=${d5} d1=${d1}`);
  assert.ok(retryDelayMs(20, 500, 60_000) <= 75_000);
});

test('receipt monotonicity: never regress, unknown never advances', () => {
  assert.equal(isReceiptProgress('sent', 'delivered'), true);
  assert.equal(isReceiptProgress('delivered', 'read'), true);
  assert.equal(isReceiptProgress('read', 'delivered'), false);
  assert.equal(isReceiptProgress('sent', 'sent'), false);
  assert.equal(isReceiptProgress('sent', 'unknown'), false);
  assert.equal(isReceiptProgress('failed', 'delivered'), true); // state changed away from failed
  assert.equal(isReceiptProgress('failed', 'failed'), false);
});

test('toCanonicalReceiptStatus maps provider-native strings', () => {
  assert.equal(toCanonicalReceiptStatus('server_ack'), 'sent');
  assert.equal(toCanonicalReceiptStatus('delivery_ack'), 'delivered');
  assert.equal(toCanonicalReceiptStatus('READ'), 'read');
  assert.equal(toCanonicalReceiptStatus('nack'), 'failed');
  assert.equal(toCanonicalReceiptStatus('???'), 'unknown');
  assert.equal(toCanonicalReceiptStatus(null), 'unknown');
});

test('message state machine allows legal path, blocks skips', () => {
  assert.equal(isLegalMessageTransition('RECEIVED', 'VALIDATED'), true);
  assert.equal(isLegalMessageTransition('VALIDATED', 'ENQUEUED'), true);
  assert.equal(isLegalMessageTransition('ENQUEUED', 'PROCESSING'), true);
  assert.equal(isLegalMessageTransition('PROCESSING', 'PROCESSED'), true);
  assert.equal(isLegalMessageTransition('RECEIVED', 'PROCESSED'), false);
  assert.equal(isLegalMessageTransition('PROCESSED', 'ENQUEUED'), false);
  assert.equal(isLegalMessageTransition('DEADLETTER', 'ENQUEUED'), true); // replay path
  assert.equal(isLegalMessageTransition('FAILED', 'DEADLETTER'), true);
});

test('media state machine covers inbound + outbound', () => {
  assert.equal(isLegalMediaTransition('PENDING', 'DOWNLOADING'), true);
  assert.equal(isLegalMediaTransition('PENDING', 'FETCHING'), true);
  assert.equal(isLegalMediaTransition('VALIDATING', 'STORED'), true);
  assert.equal(isLegalMediaTransition('VALIDATING', 'SENDING'), true);
  assert.equal(isLegalMediaTransition('ATTACHED', 'SENDING'), false);
  assert.equal(isLegalMediaTransition('FAILED', 'DEADLETTER'), true);
});
