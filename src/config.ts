import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
    apiPort: z.coerce.number().default(8080),
    logLevel: z.string().default('info'),
    env: z.string().default('development'),

    // Database
    databaseUrl: z.string(),

    // Redis
    redisUrl: z.string(),

    // Evolution
    evolutionBaseUrl: z.string(),
    evolutionApiKey: z.string(),
    webhookSecretEvolution: z.string(),

    // Chatwoot
    chatwootBaseUrl: z.string(),
    chatwootAccountId: z.string(),
    chatwootApiToken: z.string(),
    webhookSecretChatwoot: z.string(),

    // Mappings
    instanceInboxMapJson: z.string(),

    // Worker
    workerConcurrency: z.coerce.number().default(5),

    // Features
    dedupeTtlSeconds: z.coerce.number().default(604800),
    retryMaxAttempts: z.coerce.number().default(8),
    dlqEnabled: z.string().transform((v) => v === 'true').default('true'),

    // Feature Flags
    featureMedia: z.string().transform((v) => v === 'true').default('false'),
    featureReceipts: z.string().transform((v) => v === 'true').default('false'),
    instanceMonitor: z.string().transform((v) => v === 'true').default('false'),

    // Media Config
    mediaStorageDriver: z.string().default('filesystem'),
    mediaStoragePath: z.string().default('/data/media'),

    // Monitor Config
    monitorIntervalSeconds: z.coerce.number().default(60),
});

const parsed = envSchema.safeParse({
    apiPort: process.env.PORT,
    logLevel: process.env.LOG_LEVEL,
    env: process.env.ENV,
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    evolutionBaseUrl: process.env.EVOLUTION_BASE_URL,
    evolutionApiKey: process.env.EVOLUTION_API_KEY,
    webhookSecretEvolution: process.env.WEBHOOK_SECRET_EVOLUTION,
    chatwootBaseUrl: process.env.CHATWOOT_BASE_URL,
    chatwootAccountId: process.env.CHATWOOT_ACCOUNT_ID,
    chatwootApiToken: process.env.CHATWOOT_API_TOKEN,
    webhookSecretChatwoot: process.env.WEBHOOK_SECRET_CHATWOOT,
    instanceInboxMapJson: process.env.INSTANCE_INBOX_MAP_JSON,
    workerConcurrency: process.env.WORKER_CONCURRENCY,
    dedupeTtlSeconds: process.env.DEDUPE_TTL_SECONDS,
    retryMaxAttempts: process.env.RETRY_MAX_ATTEMPTS,
    dlqEnabled: process.env.DLQ_ENABLED,
    featureMedia: process.env.FEATURE_MEDIA,
    featureReceipts: process.env.FEATURE_RECEIPTS,
    instanceMonitor: process.env.INSTANCE_MONITOR,
    mediaStorageDriver: process.env.MEDIA_STORAGE_DRIVER,
    mediaStoragePath: process.env.MEDIA_STORAGE_PATH,
    monitorIntervalSeconds: process.env.MONITOR_INTERVAL_SECONDS,
});

if (!parsed.success) {
    console.error('❌ Invalid environment variables:', parsed.error.format());
    process.exit(1);
}

export const config = parsed.data;

export const getInstanceInboxMap = (): Record<string, number> => {
    try {
        return JSON.parse(config.instanceInboxMapJson);
    } catch (e) {
        console.error('Failed to parse INSTANCE_INBOX_MAP_JSON');
        return {};
    }
};
