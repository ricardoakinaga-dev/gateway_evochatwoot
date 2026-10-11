/**
 * Centralized, strongly-typed configuration (Zod). All application code reads
 * config through this module — never process.env directly.
 * Backward compatible: legacy env names keep working (documented aliases).
 */
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const urlSchema = (label: string) => z.string().url(`${label} must be a valid URL`).max(512);

const envSchema = z.object({
  nodeEnv: z.enum(['development', 'test', 'production']).default('development'),
  apiPort: z.coerce.number().int().min(1).max(65535).default(8080),
  logLevel: z.enum(['debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  env: z.string().default('development'),

  // Database
  databaseUrl: z.string().min(1, 'DATABASE_URL is required'),
  dbPoolMax: z.coerce.number().int().min(1).max(100).default(10),
  dbIdleTimeoutMs: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  dbConnectionTimeoutMs: z.coerce.number().int().min(1000).max(60_000).default(5000),
  dbStatementTimeoutMs: z.coerce.number().int().min(1000).max(300_000).default(15_000),
  dbSslMode: z.enum(['auto', 'require', 'disable']).default('auto'),
  dbSslCaPath: z.string().max(1024).optional(),

  // Redis
  redisUrl: z.string().min(1, 'REDIS_URL is required'),

  // Evolution
  evolutionBaseUrl: urlSchema('EVOLUTION_BASE_URL'),
  evolutionApiKey: z.string().min(8, 'EVOLUTION_API_KEY looks invalid'),
  evolutionTimeoutMs: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  webhookSecretEvolution: z.string().min(8, 'WEBHOOK_SECRET_EVOLUTION is required'),
  allowLegacyQuerySecret: z
    .string()
    .transform((v) => v === 'true')
    .default('false'),

  // Connect Desk (the downstream system of record for inbound conversations)
  deskBaseUrl: urlSchema('DESK_BASE_URL').default('http://127.0.0.1:1'),
  deskWebhookSecret: z.string().min(8, 'DESK_WEBHOOK_SECRET is required').default('desk-disabled'),
  deskTimeoutMs: z.coerce.number().int().min(1000).max(120_000).default(15_000),

  // Chatwoot
  chatwootEnabled: z.string().transform((v) => v === 'true').default('false'),
  chatwootBaseUrl: urlSchema('CHATWOOT_BASE_URL').default('http://127.0.0.1:1'),
  chatwootAccountId: z.coerce.number().int().positive().default(1),
  chatwootApiToken: z.string().min(8, 'CHATWOOT_API_TOKEN is required').default('chatwoot-disabled'),
  webhookSecretChatwoot: z.string().min(8, 'WEBHOOK_SECRET_CHATWOOT is required').default('chatwoot-disabled'),
  chatwootTimeoutMs: z.coerce.number().int().min(1000).max(120_000).default(15_000),

  // Mappings
  instanceInboxMapJson: z.string().min(2, 'INSTANCE_INBOX_MAP_JSON is required'),
  allowedAccountIds: z.string().default(''),

  // Worker / queues
  workerConcurrency: z.coerce.number().int().min(1).max(100).default(5),
  // Media jobs hold full bounded buffers in memory; keep separate low concurrency.
  mediaWorkerConcurrency: z.coerce.number().int().min(1).max(50).default(2),

  // Reliability
  dedupeTtlSeconds: z.coerce.number().int().min(60).max(2_592_000).default(604800),
  retryMaxAttempts: z.coerce.number().int().min(1).max(20).default(8),

  // Ops auth: JSON {"<token>":"admin|operator|ops-reader|health-reader"}
  opsTokensJson: z.string().default('{}'),

  // Rate limiting
  rateLimitWebhookMax: z.coerce.number().int().min(10).max(100_000).default(600),
  rateLimitWebhookWindowMs: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  rateLimitAdminMax: z.coerce.number().int().min(5).max(10_000).default(120),
  rateLimitAdminWindowMs: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  trustProxy: z
    .string()
    .transform((v) => v === 'true')
    .default('false'),

  // HTTP surface
  bodyLimitBytes: z.coerce.number().int().min(16_384).max(5_000_000).default(1_048_576),

  // Feature flags
  featureMedia: z
    .string()
    .transform((v) => v === 'true')
    .default('true'),
  featureReceipts: z
    .string()
    .transform((v) => v === 'true')
    .default('true'),
  instanceMonitor: z
    .string()
    .transform((v) => v === 'true')
    .default('false'),

  // Media policy
  mediaStorageDriver: z.enum(['filesystem']).default('filesystem'),
  mediaStoragePath: z.string().default('/data/media'),
  mediaMaxBytes: z.coerce.number().int().min(1024).max(200_000_000).default(25_000_000),
  mediaDownloadTimeoutMs: z.coerce.number().int().min(2000).max(180_000).default(30_000),
  mediaAllowedMime: z
    .string()
    .default('image/jpeg,image/png,image/webp,audio/ogg,audio/mpeg,video/mp4,application/pdf'),

  // Retention (days, 0 = keep per policy default documented)
  retentionRawDays: z.coerce.number().int().min(1).max(3650).default(180),
  retentionMediaDays: z.coerce.number().int().min(1).max(3650).default(365),
  retentionDlqDays: z.coerce.number().int().min(1).max(3650).default(365),

  // Schema / runtime safety
  expectedSchemaVersion: z.coerce.number().int().min(1).default(6),
  allowRuntimeDdl: z
    .string()
    .transform((v) => v === 'true')
    .default('false'),

  // DLQ compat
  dlqEnabled: z
    .string()
    .transform((v) => v === 'true')
    .default('true'),

  monitorIntervalSeconds: z.coerce.number().int().min(10).max(3600).default(60),
});

export type AppConfig = z.infer<typeof envSchema>;

function parse(): AppConfig {
  const parsed = envSchema.safeParse({
    nodeEnv: process.env.NODE_ENV,
    apiPort: process.env.PORT,
    logLevel: process.env.LOG_LEVEL,
    env: process.env.ENV,
    databaseUrl: process.env.DATABASE_URL,
    dbPoolMax: process.env.DB_POOL_MAX,
    dbIdleTimeoutMs: process.env.DB_IDLE_TIMEOUT_MS,
    dbConnectionTimeoutMs: process.env.DB_CONNECTION_TIMEOUT_MS,
    dbStatementTimeoutMs: process.env.DB_STATEMENT_TIMEOUT_MS,
    dbSslMode: process.env.DB_SSL_MODE,
    dbSslCaPath: process.env.DB_SSL_CA_PATH,
    redisUrl: process.env.REDIS_URL,
    evolutionBaseUrl: process.env.EVOLUTION_BASE_URL,
    evolutionApiKey: process.env.EVOLUTION_API_KEY,
    evolutionTimeoutMs: process.env.EVOLUTION_TIMEOUT_MS,
    webhookSecretEvolution: process.env.WEBHOOK_SECRET_EVOLUTION,
    allowLegacyQuerySecret: process.env.ALLOW_LEGACY_QUERY_SECRET,
    deskBaseUrl: process.env.DESK_BASE_URL,
    deskWebhookSecret: process.env.DESK_WEBHOOK_SECRET,
    deskTimeoutMs: process.env.DESK_TIMEOUT_MS,
    chatwootEnabled: process.env.CHATWOOT_ENABLED,
    chatwootBaseUrl: process.env.CHATWOOT_BASE_URL,
    chatwootAccountId: process.env.CHATWOOT_ACCOUNT_ID,
    chatwootApiToken: process.env.CHATWOOT_API_TOKEN,
    webhookSecretChatwoot: process.env.WEBHOOK_SECRET_CHATWOOT,
    chatwootTimeoutMs: process.env.CHATWOOT_TIMEOUT_MS,
    instanceInboxMapJson: process.env.INSTANCE_INBOX_MAP_JSON,
    allowedAccountIds: process.env.ALLOWED_ACCOUNT_IDS,
    workerConcurrency: process.env.WORKER_CONCURRENCY,
    mediaWorkerConcurrency: process.env.MEDIA_WORKER_CONCURRENCY,
    dedupeTtlSeconds: process.env.DEDUPE_TTL_SECONDS,
    retryMaxAttempts: process.env.RETRY_MAX_ATTEMPTS,
    opsTokensJson: process.env.OPS_TOKENS_JSON,
    rateLimitWebhookMax: process.env.RATE_LIMIT_WEBHOOK_MAX,
    rateLimitWebhookWindowMs: process.env.RATE_LIMIT_WEBHOOK_WINDOW_MS,
    rateLimitAdminMax: process.env.RATE_LIMIT_ADMIN_MAX,
    rateLimitAdminWindowMs: process.env.RATE_LIMIT_ADMIN_WINDOW_MS,
    trustProxy: process.env.TRUST_PROXY,
    bodyLimitBytes: process.env.BODY_LIMIT_BYTES,
    featureMedia: process.env.FEATURE_MEDIA ?? 'true',
    featureReceipts: process.env.FEATURE_RECEIPTS ?? 'true',
    instanceMonitor: process.env.INSTANCE_MONITOR,
    mediaStorageDriver: process.env.MEDIA_STORAGE_DRIVER,
    mediaStoragePath: process.env.MEDIA_STORAGE_PATH,
    mediaMaxBytes: process.env.MEDIA_MAX_BYTES,
    mediaDownloadTimeoutMs: process.env.MEDIA_DOWNLOAD_TIMEOUT_MS,
    mediaAllowedMime: process.env.MEDIA_ALLOWED_MIME,
    retentionRawDays: process.env.RETENTION_RAW_DAYS,
    retentionMediaDays: process.env.RETENTION_MEDIA_DAYS,
    retentionDlqDays: process.env.RETENTION_DLQ_DAYS,
    expectedSchemaVersion: process.env.EXPECTED_SCHEMA_VERSION,
    allowRuntimeDdl: process.env.ALLOW_RUNTIME_DDL,
    dlqEnabled: process.env.DLQ_ENABLED,
    monitorIntervalSeconds: process.env.MONITOR_INTERVAL_SECONDS,
  });
  if (!parsed.success) {
    console.error('Invalid environment variables:', JSON.stringify(parsed.error.format(), null, 2));
    process.exit(1);
  }
  const cfg = parsed.data;
  if (cfg.nodeEnv === 'production' || cfg.env === 'production') {
    assertProductionSafe(cfg);
  }
  return cfg;
}

function assertProductionSafe(cfg: AppConfig): void {
  const problems: string[] = [];
  if (cfg.allowRuntimeDdl) problems.push('ALLOW_RUNTIME_DDL must be false in production');
  if (cfg.allowLegacyQuerySecret) problems.push('ALLOW_LEGACY_QUERY_SECRET should be false in production');
  if (cfg.deskBaseUrl === 'http://127.0.0.1:1') problems.push('DESK_BASE_URL is required in production');
  if (cfg.deskWebhookSecret === 'desk-disabled') problems.push('DESK_WEBHOOK_SECRET is required in production');
  const weak = [/^changeme/i, /^replace_with/i, /^password$/i, /^test/i, /^1234/];
  for (const [k, v] of [
    ['WEBHOOK_SECRET_EVOLUTION', cfg.webhookSecretEvolution],
    ['EVOLUTION_API_KEY', cfg.evolutionApiKey],
  ] as const) {
    if (weak.some((re) => re.test(v))) problems.push(`${k} looks like a placeholder`);
  }
  if (problems.length > 0) {
    console.error('Refusing to boot with insecure production configuration:\n- ' + problems.join('\n- '));
    process.exit(1);
  }
}

export const config: AppConfig = parse();

export function getOpsTokenRoles(): Record<string, 'health-reader' | 'ops-reader' | 'operator' | 'admin'> {
  try {
    const raw = JSON.parse(config.opsTokensJson) as Record<string, string>;
    const out: Record<string, 'health-reader' | 'ops-reader' | 'operator' | 'admin'> = {};
    for (const [token, role] of Object.entries(raw)) {
      if (['health-reader', 'ops-reader', 'operator', 'admin'].includes(role)) {
        out[token] = role as 'admin';
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getAllowedAccountIds(): number[] {
  if (!config.allowedAccountIds.trim()) return [config.chatwootAccountId];
  return config.allowedAccountIds
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

export function getAllowedMimeList(): string[] {
  return config.mediaAllowedMime
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** Legacy alias kept for backward compatibility (prefer instanceMapService). */
export const getInstanceInboxMap = (): Record<string, number> => {
  try {
    return JSON.parse(config.instanceInboxMapJson) as Record<string, number>;
  } catch {
    console.error('Failed to parse INSTANCE_INBOX_MAP_JSON');
    return {};
  }
};
