import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCanonicalReceiptStatus, isReceiptProgress, type ReceiptStatus } from '../../src/domain/errors';

/**
 * §23/§24: receipt ordering over event sequences. Policy: monotonic forward
 * motion only; stale/duplicate receipts are ignored (never regress); unknown
 * never advances. Out-of-order arrival converges to the max observed status.
 */
function converge(sequence: string[]): ReceiptStatus {
  let cur: ReceiptStatus = 'unknown';
  for (const raw of sequence) {
    const next = toCanonicalReceiptStatus(raw);
    if (cur === 'unknown' && next !== 'unknown') cur = next;
    else if (isReceiptProgress(cur, next)) cur = next;
  }
  return cur;
}

test('receipts: read before delivered converges to read (no regression)', () => {
  assert.equal(converge(['read', 'delivered']), 'read');
  assert.equal(converge(['delivered', 'read']), 'read');
});

test('receipts: duplicate receipts are idempotent', () => {
  assert.equal(converge(['sent', 'sent', 'sent']), 'sent');
  assert.equal(converge(['delivered', 'delivered', 'read', 'read']), 'read');
});

test('receipts: full out-of-order storm converges to max', () => {
  assert.equal(converge(['read', 'sent', 'delivered', 'queued', 'read']), 'read');
  assert.equal(converge(['queued', 'sent', 'delivered']), 'delivered');
});

test('receipts: unknown statuses never move the needle', () => {
  assert.equal(converge(['weird-status']), 'unknown');
  assert.equal(converge(['sent', '???']), 'sent');
});

test('receipts: failed is terminal-ish (explicit failure beats silence, never regresses a read silently)', () => {
  assert.equal(isReceiptProgress('sent', 'failed'), true);
  assert.equal(isReceiptProgress('failed', 'sent'), true); // state changed away — re-evaluated, not regressed
  assert.equal(isReceiptProgress('failed', 'failed'), false);
});
