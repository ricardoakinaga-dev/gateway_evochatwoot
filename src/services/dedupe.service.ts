import Redis from 'ioredis';
import { config } from '../config';

const redis = new Redis(config.redisUrl);

export class DedupeService {
    static async isDuplicate(key: string): Promise<boolean> {
        const exists = await redis.exists(key);
        return exists === 1;
    }

    static async setDuplicate(key: string, ttlSeconds: number = config.dedupeTtlSeconds): Promise<void> {
        await redis.set(key, '1', 'EX', ttlSeconds);
    }

    /**
     * Atomic check-and-set
     * Returns true if it WAS NOT present (acquired lock), false if it WAS present (duplicate).
     */
    static async acquireLock(key: string, ttlSeconds: number = config.dedupeTtlSeconds): Promise<boolean> {
        const result = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
        return result === 'OK';
    }
}
