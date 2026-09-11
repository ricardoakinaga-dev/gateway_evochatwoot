import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Worker, Queue, QueueEvents, type Job } from 'bullmq';
import { requireRedis, uid } from './helpers';
import { getRedisConnection } from '../../src/services/queue.service';

/**
 * §31/§32 (live Redis): worker restart recovery.
 * (a) Job enqueued while no worker runs → a later worker still completes it
 *     (durable queue across restarts: no silent loss).
 * (b) Worker connection killed mid-job → lock expires → a new worker reclaims
 *     and completes it (no stuck-without-visibility: attemptsMade advances).
 */
const QNAME = 'test_restart_probe';

function testQueue(): Queue {
  const opts = {
    connection: getRedisConnection(),
    settings: { backoffStrategy: () => 500 },
  } as unknown as ConstructorParameters<typeof Queue>[1];
  return new Queue(QNAME, opts);
}

test('restart: job survives worker coming later (durable queue)', async (t: TestContext) => {
  if (!(await requireRedis(t))) return;
  const q = testQueue();
  const events = new QueueEvents(QNAME, { connection: getRedisConnection() });
  const marker = uid('late');
  try {
    const job = await q.add('work', { marker }, { attempts: 1, removeOnComplete: true });
    const worker = new Worker(
      QNAME,
      async (j: Job) => {
        if ((j.data as Record<string, unknown>)['marker'] !== marker) return { ignored: true };
        return { done: marker };
      },
      { connection: getRedisConnection() },
    );
    try {
      const out = await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('late worker timeout')), 15000);
        events.on('completed', (e: { jobId: string; returnvalue: unknown }) => {
          if (e.jobId === job.id) {
            clearTimeout(timer);
            resolve(e.returnvalue);
          }
        });
      });
      assert.deepEqual(out, { done: marker });
    } finally {
      await worker.close();
    }
  } finally {
    await events.close();
    await q.close();
  }
});

test('restart: killed worker releases the job; a new worker completes it', async (t: TestContext) => {
  if (!(await requireRedis(t))) return;
  const q = testQueue();
  const events = new QueueEvents(QNAME, { connection: getRedisConnection() });
  const marker = uid('kill');
  let started = false;
  const workerA = new Worker(
    QNAME,
    async (j: Job) => {
      if ((j.data as Record<string, unknown>)['marker'] !== marker) return { ignored: true };
      started = true;
      // Simulate a long job that never finishes on this worker.
      await new Promise((r) => setTimeout(r, 60_000));
      return { done: marker };
    },
    { connection: getRedisConnection(), lockDuration: 1500, stalledInterval: 1000 },
  );
  try {
    const job = await q.add('work', { marker }, { attempts: 3, backoff: { type: 'custom' } });
    // Wait until worker A holds the job, then kill its connection (SIGKILL analog).
    const deadline = Date.now() + 15000;
    while (!started && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.ok(started, 'worker A never picked up the job');
    await workerA.disconnect();
    // New worker must reclaim after lock expiry (no silent loss, no stuck job).
    const workerB = new Worker(
      QNAME,
      async (j: Job) => {
        if ((j.data as Record<string, unknown>)['marker'] !== marker) return { ignored: true };
        return { done: marker, attemptsMade: j.attemptsMade };
      },
      { connection: getRedisConnection(), lockDuration: 15000 },
    );
    try {
      const out = (await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('reclaim timeout')), 45000);
        events.on('completed', (e: { jobId: string; returnvalue: unknown }) => {
          if (e.jobId === job.id) {
            clearTimeout(timer);
            resolve(e.returnvalue);
          }
        });
      })) as { done?: string; attemptsMade?: number };
      assert.equal(out.done, marker);
      assert.ok((out.attemptsMade ?? 0) >= 1, 'reclaimed job shows prior attempt (visible, not silent)');
    } finally {
      await workerB.close();
    }
  } finally {
    await workerA.close().catch(() => undefined);
    await events.close();
    await q.close();
  }
});
