/**
 * Fast Redis dedupe layer. Lazy connection (import-safe), atomic SET NX.
 *
 * FAIL-OPEN BY DESIGN — safe ONLY because every external side-effect path
 * re-verifies ownership against the PostgreSQL durable layer
 * (idempotency.service, which throws on DB failure) before acting:
 * inbound claimInbound, outbound intents, Chatwoot-ingress webhook claims,
 * media stage claims. Redis here is a cheap pre-filter, never the authority.
 * Readiness MUST NOT use this helper (see queue.service pingRedis).
 */
import Redis from 'ioredis';
import { config } from '../config';

let redis: Redis | null = null;

function client(): Redis {
  if (!redis) {
    redis = new Redis(config.redisUrl, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: false,
      retryStrategy: (times) => Math.min(times * 50, 1000),
      tls: config.redisUrl.startsWith('rediss://') ? {} : undefined,
    });
    redis.on('error', () => {
      /* health endpoint surfaces outages */
    });
  }
  return redis;
}

export function closeDedupe(): void {
  if (redis) {
    redis.disconnect();
    redis = null;
  }
}

export class DedupeService {
  static async isDuplicate(key: string): Promise<boolean> {
    try {
      const exists = await client().exists(key);
      return exists === 1;
    } catch {
      return false; // fail-open: durable layer decides
    }
  }

  static async setDuplicate(key: string, ttlSeconds: number = config.dedupeTtlSeconds): Promise<void> {
    try {
      await client().set(key, '1', 'EX', ttlSeconds);
    } catch {
      /* durable layer decides */
    }
  }

  /**
   * Atomic check-and-set. true = acquired (not a duplicate), false = duplicate.
   * On Redis outage returns true (fail-open) — PostgreSQL is authoritative.
   */
  static async acquireLock(key: string, ttlSeconds: number = config.dedupeTtlSeconds): Promise<boolean> {
    try {
      const result = await client().set(key, '1', 'EX', ttlSeconds, 'NX');
      return result === 'OK';
    } catch {
      return true;
    }
  }
}
