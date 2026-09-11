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
  await Promise.allSettled([
    inboundQueue.close(),
    outboundQueue.close(),
    mediaQueue.close(),
    receiptQueue.close(),
    inboundEvents.close(),
    outboundEvents.close(),
  ]);
  if (sharedConnection) {
    sharedConnection.disconnect();
    sharedConnection = null;
  }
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
      if (!inner) inner = new Queue(name, { connection: getRedisConnection() });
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

/** Backoff strategy: exponential with jitter (BullMQ custom strategy hook reads this). */
export function computeBackoffDelay(attemptsMade: number): number {
  return retryDelayMs(attemptsMade + 1, 500);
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
