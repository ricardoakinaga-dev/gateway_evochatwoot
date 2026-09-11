/**
 * Centralized BullMQ topology: stable singleton queues (inbound, outbound,
 * media, receipt). No per-enqueue `new Queue()`. One shared Redis connection
 * source with lazy init (import-safe when Redis is down).
 */
import { Queue, QueueEvents, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config';
import { retryDelayMs } from '../domain/errors';

export const QUEUE_NAMES = {
  inbound: 'wa_inbound_process',
  outbound: 'cw_outbound_send',
  media: 'media_process',
  receipt: 'receipt_process',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

let sharedConnection: IORedis | null = null;
const activeQueues = new Set<Queue>();
const activeQueueEvents = new Set<QueueEvents>();

export function getRedisConnection(): IORedis {
  if (!sharedConnection) {
    sharedConnection = new IORedis(config.redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      retryStrategy: (times) => Math.min(times * 50, 2000),
      tls: config.redisUrl.startsWith('rediss://') ? {} : undefined,
    });
    sharedConnection.on('error', () => {
      /* surfaced via health checks, not import crash */
    });
  }
  return sharedConnection;
}

export async function closeQueues(): Promise<void> {
  // Close only resources that were actually materialized. Calling close() on
  // every lazy proxy would create eight Redis clients during shutdown/tests.
  const resources = [...activeQueues, ...activeQueueEvents];
  const closing = Promise.allSettled(resources.map((resource) => resource.close()));
  const timeout = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 1000);
    timer.unref?.();
  });
  await Promise.race([closing, timeout]);
  if (sharedConnection) {
    sharedConnection.disconnect();
    sharedConnection = null;
  }
  activeQueues.clear();
  activeQueueEvents.clear();
}

/**
 * Direct Redis liveness probe (PING) with bounded timeout — fail-closed.
 * Never use DedupeService (fail-open) for readiness (§12).
 * An explicit redisUrl override creates an isolated throwaway client (used by
 * fail-closed tests to prove DOWN is reported without touching shared state).
 */
export async function pingRedis(
  timeoutMs = 3000,
  redisUrl?: string,
): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
  const start = Date.now();
  let temp: IORedis | null = null;
  try {
    const client = redisUrl
      ? (temp = new IORedis(redisUrl, {
          maxRetriesPerRequest: 1,
          enableReadyCheck: false,
          retryStrategy: () => null,
        }))
      : getRedisConnection();
    const pong = await Promise.race([
      client.ping(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('ERR_REDIS_PING_TIMEOUT')), timeoutMs)),
    ]);
    if (pong !== 'PONG') return { ok: false, error: `unexpected PING reply: ${String(pong).slice(0, 32)}` };
    return { ok: true, latencyMs: Date.now() - start };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 120) };
  } finally {
    if (temp) temp.disconnect();
  }
}

/** Raw ioredis connection state for readiness/observability (§43). */
export function redisConnectionState(): string {
  if (!sharedConnection) return 'uninitialized';
  return sharedConnection.status;
}

function baseJobOptions(kind: 'default' | 'media' | 'receipt'): JobsOptions {
  const attempts = kind === 'default' ? config.retryMaxAttempts : 3;
  return {
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts,
    backoff: { type: 'custom' },
  };
}

function lazyQueue(name: QueueName): Queue {
  let inner: Queue | null = null;
  return new Proxy({} as Queue, {
    get(_t, prop) {
      if (!inner) {
        // §41: BullMQ v4 reads the custom backoff strategy from QUEUE opts
        // (queue.opts.settings.backoffStrategy at moveToFailed time), NOT from
        // Worker opts. Wiring it only on the Worker leaves `backoff: {type:
        // 'custom'}` jobs throwing "Unknown backoff strategy" on retry.
        const opts = {
          connection: getRedisConnection(),
          settings: { backoffStrategy: queueBackoffStrategy },
        } as unknown as ConstructorParameters<typeof Queue>[1];
        inner = new Queue(name, opts);
        activeQueues.add(inner);
      }
      const v = (inner as unknown as Record<string | symbol, unknown>)[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(inner) : v;
    },
  });
}

function lazyQueueEvents(name: QueueName): QueueEvents {
  let inner: QueueEvents | null = null;
  return new Proxy({} as QueueEvents, {
    get(_t, prop) {
      if (!inner) inner = new QueueEvents(name, { connection: getRedisConnection() });
      if (inner) activeQueueEvents.add(inner);
      const v = (inner as unknown as Record<string | symbol, unknown>)[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(inner) : v;
    },
  });
}

export const inboundQueue: Queue = lazyQueue(QUEUE_NAMES.inbound);
export const outboundQueue: Queue = lazyQueue(QUEUE_NAMES.outbound);
export const mediaQueue: Queue = lazyQueue(QUEUE_NAMES.media);
export const receiptQueue: Queue = lazyQueue(QUEUE_NAMES.receipt);

export const inboundEvents: QueueEvents = lazyQueueEvents(QUEUE_NAMES.inbound);
export const outboundEvents: QueueEvents = lazyQueueEvents(QUEUE_NAMES.outbound);
export const mediaEvents: QueueEvents = lazyQueueEvents(QUEUE_NAMES.media);
export const receiptEvents: QueueEvents = lazyQueueEvents(QUEUE_NAMES.receipt);

/** Backoff strategy: exponential with jitter (BullMQ custom strategy hook reads this). */
export function computeBackoffDelay(attemptsMade: number): number {
  return retryDelayMs(attemptsMade + 1, 500);
}

/**
 * Strategy wired into every Queue's settings (§41). Signature matches BullMQ's
 * BackoffStrategy (attemptsMade, type?, err?, job?). attemptsMade is 0-based
 * count of failed attempts so far; delay grows exponentially with jitter.
 */
function queueBackoffStrategy(attemptsMade: number): number {
  return computeBackoffDelay(attemptsMade);
}

export class QueueService {
  static async enqueueInbound(data: Record<string, unknown>, opts?: JobsOptions) {
    return inboundQueue.add('process', data, { ...baseJobOptions('default'), ...opts });
  }
  static async enqueueOutbound(data: Record<string, unknown>, opts?: JobsOptions) {
    return outboundQueue.add('send', data, { ...baseJobOptions('default'), ...opts });
  }
  static async enqueueMedia(data: Record<string, unknown>, opts?: JobsOptions) {
    return mediaQueue.add('download', data, { ...baseJobOptions('media'), ...opts });
  }
  static async enqueueReceipt(data: Record<string, unknown>, opts?: JobsOptions) {
    return receiptQueue.add('update', data, { ...baseJobOptions('receipt'), ...opts });
  }
}
