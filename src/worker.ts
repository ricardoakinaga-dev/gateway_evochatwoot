import { Worker, Job } from 'bullmq';
import IORedis from 'ioredis';
import { config } from './config';
import { ensureSchema } from './services/pg';
import { inboundProcessor } from './processors/inbound.processor';
import { outboundProcessor } from './processors/outbound.processor';
import { mediaProcessor } from './processors/media.processor';
import { receiptProcessor } from './processors/receipt.processor';
import { AuditService } from './services/audit.service';

const startWorker = async () => {
  try {
    console.log('[WORKER] Starting system...');

    // 1. Garante schema do banco (tabelas conversations, media_assets, etc)
    await ensureSchema();

    const connection = new IORedis(config.redisUrl, {
      maxRetriesPerRequest: null,
      retryStrategy: (times) => Math.min(times * 50, 2000)
    });

    const workerOptions = {
      connection,
      concurrency: config.workerConcurrency
    };

    // Wrapper para logs limpos e tratamento de erro
    const wrapProcessor = (name: string, processor: (job: Job) => Promise<any>) => {
      return async (job: Job) => {
        const start = Date.now();
        const { correlationId, rawEventId } = job.data;
        // Log simples de início
        console.log(`[WORKER][${name}] ▶️ Job ${job.id} started`);

        try {
          const result = await processor(job);
          console.log(`[WORKER][${name}] ✅ Job ${job.id} success (${Date.now() - start}ms)`);
          return result;

        } catch (err: any) {
          const apiError = err.response?.data ? JSON.stringify(err.response.data) : null;
          const errorMessage = apiError || err.message;

          console.error(`[WORKER][${name}] ❌ FAILED Job ${job.id}:`, errorMessage);

          if (rawEventId) {
            await AuditService.failEvent(rawEventId, {
              message: errorMessage,
              stack: err.stack,
              step: name
            });
          }
          throw err;
        }
      };
    };

    // Workers Principais
    new Worker('wa_inbound_process', wrapProcessor('INBOUND', inboundProcessor), workerOptions);
    new Worker('cw_outbound_send', wrapProcessor('OUTBOUND', outboundProcessor), workerOptions);

    // Media Worker (Condicional pela ENV)
    if (config.featureMedia) {
      console.log('[WORKER] Media Processor: ENABLED');
      new Worker('media_process', wrapProcessor('MEDIA', mediaProcessor), workerOptions);
    } else {
      console.log('[WORKER] Media Processor: DISABLED (Check FEATURE_MEDIA env)');
    }

    if (config.featureReceipts) {
      console.log('[WORKER] Receipt Processor: ENABLED');
      new Worker('receipt_process', wrapProcessor('RECEIPT', receiptProcessor), workerOptions);
    }

    console.log(`[WORKER] 🚀 Active with concurrency: ${config.workerConcurrency}`);

  } catch (e) {
    console.error('[WORKER] 💀 Fatal startup error:', e);
    process.exit(1);
  }
};

startWorker();