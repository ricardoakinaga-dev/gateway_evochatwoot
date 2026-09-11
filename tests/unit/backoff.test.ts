import { test } from 'node:test';
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { Backoffs } from 'bullmq';
import { computeBackoffDelay, inboundQueue, closeQueues } from '../../src/services/queue.service';

// Inspecting queue opts instantiates the lazy Queue + shared Redis client.
// Close everything so the runner exits (no live Redis in unit env).
after(async () => {
  await closeQueues();
});

/**
 * §41 proof: BullMQ v4 resolves `backoff: {type:'custom'}` through
 * queue.opts.settings.backoffStrategy at moveToFailed time — NOT Worker opts.
 * These tests prove (a) every Queue carries the strategy, and (b) the wired
 * strategy produces the same bounded exponential+jitter delays the job layer
 * expects, via BullMQ's own Backoffs.calculate.
 */
test('backoff: every queue carries settings.backoffStrategy (not just the Worker)', () => {
  const opts = (inboundQueue as unknown as { opts: { settings?: { backoffStrategy?: unknown } } }).opts;
  assert.equal(typeof opts?.settings?.backoffStrategy, 'function');
});

test('backoff: BullMQ Backoffs.calculate resolves custom type through queue strategy', async () => {
  const opts = (inboundQueue as unknown as { opts: { settings?: { backoffStrategy?: unknown } } }).opts;
  const strategy = opts?.settings?.backoffStrategy as unknown as (
    attemptsMade: number,
    type?: string,
    err?: Error,
  ) => number;
  for (const attemptsMade of [0, 1, 2, 5]) {
    const delay = await Backoffs.calculate(
      { type: 'custom' },
      attemptsMade,
      new Error('x'),
      undefined as never,
      strategy,
    );
    assert.equal(typeof delay, 'number');
    assert.ok((delay as number) > 0, `attempt ${attemptsMade}`);
    assert.ok((delay as number) <= 90_000, `attempt ${attemptsMade} bounded`);
  }
});

test('backoff: custom type WITHOUT strategy throws (why the wiring matters)', () => {
  // BullMQ's lookupStrategy throws synchronously when no custom strategy is
  // registered — exactly what happened before the Queue-level wiring fix.
  assert.throws(
    () => Backoffs.calculate({ type: 'custom' }, 1, new Error('x'), undefined as never, undefined as never),
    /Unknown backoff strategy/,
  );
});

test('backoff: computeBackoffDelay matches retryDelayMs shape (grows, jittered, capped)', () => {
  const samples = new Set<number>();
  for (let i = 0; i < 20; i++) samples.add(computeBackoffDelay(0));
  assert.ok(samples.size > 1, 'jitter present');
  assert.ok(computeBackoffDelay(0) >= 500);
  assert.ok(computeBackoffDelay(0) <= 625);
  assert.ok(computeBackoffDelay(6) > computeBackoffDelay(0));
  assert.ok(computeBackoffDelay(100) <= 75_000);
  // Same exponential shape as retryDelayMs(attempt+1): attempt index 2 → 500*2^2=2000 base.
  const d2 = computeBackoffDelay(2);
  assert.ok(d2 >= 2000 && d2 <= 2500, `d2=${d2}`);
});
