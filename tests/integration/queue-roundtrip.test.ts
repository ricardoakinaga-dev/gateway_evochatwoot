import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, QueueEvents, type Job } from 'bullmq';
import { requireRedis, uid } from './helpers';
import { getRedisConnection, QUEUE_NAMES, QueueService } from '../../src/services/queue.service';

/**
 * §26/§41 at the BullMQ level (live Redis): enqueue → worker → completed,
 * and a failing job is delayed by the wired custom backoff (not immediate,
 * not "Unknown backoff strategy").
 */
test('queue: enqueue → worker → completed roundtrip', async (t: TestContext) => {
  if (!(await requireRedis(t))) return;
  const connection = getRedisConnection();
  const marker = uid('rt');
  const worker = new Worker(
    QUEUE_NAMES.inbound,
    async (job: Job) => {
      if ((job.data as Record<string, unknown>)['marker'] !== marker) return { ignored: true };
      return { ok: true, marker };
    },
    { connection },
  );
  const events = new QueueEvents(QUEUE_NAMES.inbound, { connection });
  try {
    await worker.waitUntilReady();
    await events.waitUntilReady();
    const job = await QueueService.enqueueInbound({ marker, probe: true });
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('completed event timeout')), 15000);
      events.on('completed', (e: { jobId: string; returnvalue: unknown }) => {
        if (e.jobId === job.id) {
          clearTimeout(timer);
          resolve(e.returnvalue);
        }
      });
    });
    assert.deepEqual(result, { ok: true, marker });
  } finally {
    await worker.close();
    await events.close();
  }
});

test('queue: failing job waits custom backoff before retry (no Unknown strategy)', async (t: TestContext) => {
  if (!(await requireRedis(t))) return;
  const connection = getRedisConnection();
  const marker = uid('bo');
  const attempts: number[] = [];
  const worker = new Worker(
    QUEUE_NAMES.outbound,
    async (job: Job) => {
      if ((job.data as Record<string, unknown>)['marker'] !== marker) return { ignored: true };
      attempts.push(Date.now());
      if (attempts.length < 2) throw new Error('ERR_BOOM_RETRY_ME');
      return { ok: true };
    },
    { connection },
  );
  const events = new QueueEvents(QUEUE_NAMES.outbound, { connection });
  try {
    await worker.waitUntilReady();
    await events.waitUntilReady();
    const j = await QueueService.enqueueOutbound({ marker, probe: true }, { attempts: 2, backoff: { type: 'custom' } });
    const jobId = j.id as string;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('completed event timeout')), 20000);
      events.on('completed', (e: { jobId: string }) => {
        if (e.jobId === jobId) {
          clearTimeout(timer);
          resolve();
        }
      });
      events.on('failed', (e: { jobId: string; failedReason: string }) => {
        if (e.jobId === jobId && /Unknown backoff strategy/.test(e.failedReason ?? '')) {
          clearTimeout(timer);
          reject(new Error('custom backoff strategy NOT wired — Unknown backoff strategy'));
        }
      });
    });
    assert.equal(attempts.length, 2);
    const gap = (attempts[1] as number) - (attempts[0] as number);
    assert.ok(gap >= 400, `expected custom backoff delay, got gap ${gap}ms`);
    assert.ok(gap < 15000, `backoff gap unreasonably large: ${gap}ms`);
  } finally {
    await worker.close();
    await events.close();
  }
});
