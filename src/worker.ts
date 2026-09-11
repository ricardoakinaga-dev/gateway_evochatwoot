/**
 * Worker entrypoint: verifies schema, owns BullMQ workers with centralized
 * backoff, classifies failures into retryable/terminal (terminal → DLQ),
 * and shuts down gracefully on SIGTERM/SIGINT with a bounded timeout.
 */
import { Worker, type Job } from 'bullmq';
import { config } from './config';
import { verifySchemaVersion, closePool } from './services/pg';
import { getRedisConnection, QUEUE_NAMES, computeBackoffDelay, closeQueues } from './services/queue.service';
import { inboundProcessor } from './processors/inbound.processor';
import { outboundProcessor } from './processors/outbound.processor';
import { mediaProcessor } from './processors/media.processor';
import { receiptProcessor } from './processors/receipt.processor';
import { monitorProcessor } from './processors/monitor.processor';
import { AuditService } from './services/audit.service';
import { DITService } from './services/dlq.service';
import { classifyProviderError } from './domain/errors';
import { logger } from './services/logger.service';
import { safeErrorSummary } from './security/redaction';
import { metrics } from './infrastructure/metrics';

const workers: Worker[] = [];
// Queues created outside the workers array (monitor repeat queue) — closed on shutdown (§42).
const extraQueues: Array<{ close: () => Promise<void> }> = [];
let shuttingDown = false;

function wrapProcessor(
  name: 'inbound' | 'outbound' | 'media' | 'receipt' | 'monitor',
  processor: (job: Job) => Promise<unknown>,
) {
  return async (job: Job) => {
    const start = Date.now();
    const correlationId = (job.data as Record<string, unknown>)['correlationId'] ?? job.id ?? 'unknown';
    const rawEventId = (job.data as Record<string, unknown>)['rawEventId'] as string | undefined;
    const enqueuedAt = job.timestamp;
    if (enqueuedAt) metrics.queueLatency.observe({ queue: name }, Math.max(0, (Date.now() - enqueuedAt) / 1000));
    logger.info({ queue: name, jobId: job.id, correlationId }, 'job started');
    try {
      const result = await processor(job);
      metrics.jobsProcessed.inc({ queue: name, outcome: 'success' });
      logger.info({ queue: name, jobId: job.id, correlationId, latencyMs: Date.now() - start }, 'job success');
      return result;
    } catch (err: unknown) {
      const { category, retryable } = classifyProviderError(err);
      const attemptsMade = job.attemptsMade + 1;
      metrics.jobsFailed.inc({ queue: name });
      if (attemptsMade < (job.opts.attempts ?? config.retryMaxAttempts)) metrics.jobsRetried.inc({ queue: name });
      logger.error(
        { queue: name, jobId: job.id, correlationId, category, attemptsMade, err: safeErrorSummary(err) },
        'job failed',
      );
      if (rawEventId) {
        // Terminal (non-retryable or budget exhausted) → real DLQ transition.
        const budgetExhausted = attemptsMade >= (job.opts.attempts ?? config.retryMaxAttempts);
        if (!retryable || budgetExhausted) {
          try {
            await DITService.writeDeadLetter(rawEventId, safeErrorSummary(err));
            await AuditService.updateStatus(rawEventId, 'failed', { ...safeErrorSummary(err), category });
          } catch {
            await AuditService.failEvent(rawEventId, safeErrorSummary(err)).catch(() => undefined);
          }
          if (!retryable) {
            // Permanent failures must not be retried by BullMQ either.
            (job as { discard?: () => void }).discard?.();
          }
        } else {
          await AuditService.failEvent(rawEventId, { ...safeErrorSummary(err), category }).catch(() => undefined);
        }
      }
      throw err;
    }
  };
}

async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutdown started');
  const force = setTimeout(() => {
    logger.error('worker shutdown timed out; forcing exit');
    process.exit(1);
  }, 25_000);
  force.unref();
  try {
    await Promise.all(workers.map((w) => w.close()));
    await Promise.allSettled(extraQueues.map((q) => q.close()));
    await closeQueues();
    await closePool();
    logger.info('worker shutdown complete');
    process.exit(0);
  } catch (e) {
    logger.error({ err: e }, 'worker shutdown error');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));

const startWorker = async (): Promise<void> => {
  try {
    logger.info('gateway worker starting');
    await verifySchemaVersion();
    const connection = getRedisConnection();
    // NOTE (§41): BullMQ v4 resolves `backoff: {type:'custom'}` via the QUEUE's
    // opts.settings.backoffStrategy (see queue.service lazyQueue). The Worker-level
    // settings below are kept for forward-compatibility only.
    const workerOptions = {
      connection,
      concurrency: config.workerConcurrency,
      settings: { backoffStrategy: (attemptsMade: number) => computeBackoffDelay(attemptsMade) },
    };
    // Media jobs hold full bounded buffers in memory → separate low concurrency (§16).
    const mediaOptions = { ...workerOptions, concurrency: config.mediaWorkerConcurrency };

    workers.push(
      new Worker(
        QUEUE_NAMES.inbound,
        wrapProcessor('inbound', inboundProcessor as (job: Job) => Promise<unknown>),
        workerOptions,
      ),
    );
    workers.push(
      new Worker(
        QUEUE_NAMES.outbound,
        wrapProcessor('outbound', outboundProcessor as (job: Job) => Promise<unknown>),
        workerOptions,
      ),
    );
    if (config.featureMedia) {
      logger.info('media processor enabled');
      workers.push(
        new Worker(
          QUEUE_NAMES.media,
          wrapProcessor('media', mediaProcessor as (job: Job) => Promise<unknown>),
          mediaOptions,
        ),
      );
    } else {
      logger.info('media processor disabled');
    }
    if (config.featureReceipts) {
      logger.info('receipt processor enabled');
      workers.push(
        new Worker(
          QUEUE_NAMES.receipt,
          wrapProcessor('receipt', receiptProcessor as (job: Job) => Promise<unknown>),
          workerOptions,
        ),
      );
    }
    if (config.instanceMonitor) {
      logger.info('instance monitor enabled');
      const { Queue } = await import('bullmq');
      const monitorQueue = new Queue('monitor', { connection });
      extraQueues.push(monitorQueue);
      await monitorQueue.add(
        'poll',
        {},
        { repeat: { every: config.monitorIntervalSeconds * 1000 }, removeOnComplete: true },
      );
      workers.push(
        new Worker(
          'monitor',
          wrapProcessor('monitor', monitorProcessor as (job: Job) => Promise<unknown>),
          workerOptions,
        ),
      );
    }
    logger.info(`worker active (concurrency=${config.workerConcurrency})`);
  } catch (e) {
    logger.error({ err: e }, 'worker fatal startup error');
    process.exit(1);
  }
};

void startWorker();
