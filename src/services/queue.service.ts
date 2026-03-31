import { Queue, QueueEvents, Worker, Processor, Job } from 'bullmq';
import { config } from '../config';

import IORedis from 'ioredis';

const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

export const inboundQueue = new Queue('wa_inbound_process', { connection });
export const outboundQueue = new Queue('cw_outbound_send', { connection });

export const inboundEvents = new QueueEvents('wa_inbound_process', { connection });
export const outboundEvents = new QueueEvents('cw_outbound_send', { connection });

export class QueueService {
    static async enqueueInbound(data: any, opts?: any) {
        return await inboundQueue.add('process', data, {
            removeOnComplete: true,
            removeOnFail: false, // Keep failed jobs for inspection/DLQ
            attempts: config.retryMaxAttempts,
            backoff: {
                type: 'exponential',
                delay: 500
            },
            ...opts
        });
    }

    static async enqueueOutbound(data: any, opts?: any) {
        return await outboundQueue.add('send', data, {
            removeOnComplete: true,
            removeOnFail: false,
            attempts: config.retryMaxAttempts,
            backoff: {
                type: 'exponential',
                delay: 500
            },
            ...opts
        });
    }

    static async enqueueMedia(data: any, opts?: any) {
        const q = new Queue('media_process', { connection });
        return await q.add('download', data, {
            attempts: 3,
            removeOnComplete: true,
            ...opts
        });
    }

    static async enqueueReceipt(data: any, opts?: any) {
        const q = new Queue('receipt_process', { connection });
        return await q.add('update', data, {
            attempts: 3,
            removeOnComplete: true,
            ...opts
        });
    }
}
