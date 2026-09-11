/**
 * PostgreSQL access: explicit pool, TLS policy, parameterized queries.
 * Migrations are the SOLE schema authority. Runtime DDL is forbidden unless
 * ALLOW_RUNTIME_DDL=true (dev/test escape hatch only; production refuses).
 */
import { readFileSync, existsSync } from 'fs';
import { Pool, type PoolConfig } from 'pg';
import { config } from '../config';

function buildSsl(): PoolConfig['ssl'] {
  const url = config.databaseUrl;
  const isLocal = /(localhost|127\.0\.0\.1|postgres|db)(:\d+)?\//.test(url) || url.includes('@localhost');
  if (config.dbSslMode === 'disable' || (config.dbSslMode === 'auto' && isLocal)) return false;
  if (config.dbSslCaPath && existsSync(config.dbSslCaPath)) {
    return { ca: readFileSync(config.dbSslCaPath, 'utf8') };
  }
  if (config.dbSslMode === 'require' && !config.dbSslCaPath) {
    // Explicit require without CA still verifies against system roots.
    return { rejectUnauthorized: true };
  }
  // Legacy hosting (explicit opt-in via DB_SSL_MODE=auto + DB_SSL_CA_PATH unset):
  // documented in docs/deployment.md — prefer providing a CA.
  console.warn('[DB] WARNING: TLS without custom CA verification (set DB_SSL_CA_PATH in production)');
  return { rejectUnauthorized: false };
}

export const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: buildSsl(),
  max: config.dbPoolMax,
  idleTimeoutMillis: config.dbIdleTimeoutMs,
  connectionTimeoutMillis: config.dbConnectionTimeoutMs,
  statement_timeout: config.dbStatementTimeoutMs,
});

pool.on('error', (err) => {
  console.error('[DB] pool error', (err as Error).message);
});

export const query = (text: string, params?: unknown[]) => pool.query(text, params);

export async function closePool(): Promise<void> {
  await pool.end();
}

export type PgClientLike = {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
};

/** Run fn inside a single transaction (required for advisory xact locks). */
export async function withTransaction<T>(fn: (client: PgClientLike) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    try {
      const out = await fn(client as unknown as PgClientLike);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
  } finally {
    client.release();
  }
}

/**
 * Serialize a critical section across ALL processes/hosts via a session-level
 * advisory lock. The lock is held on a dedicated pooled connection for the
 * whole section (including external side-effect calls), so concurrent workers
 * for the same key cannot interleave. Throws on DB failure (fail-closed).
 */
export async function withAdvisoryLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [key]);
    try {
      return await fn();
    } finally {
      await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [key]);
    }
  } finally {
    client.release();
  }
}

/**
 * @deprecated Runtime DDL is NOT the schema authority. Kept for
 * backward-compatible dev/test bootstrap when ALLOW_RUNTIME_DDL=true.
 * Production startup calls verifySchemaVersion() instead and fails fast.
 */
export const ensureSchema = async (): Promise<void> => {
  if (!config.allowRuntimeDdl) {
    throw new Error('ERR_RUNTIME_DDL_DISABLED: run migrations (npm run migrate) instead of ensureSchema()');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS conversation_mappings (
        conversation_id INTEGER PRIMARY KEY,
        inbox_id INTEGER NOT NULL,
        instance VARCHAR(255) NOT NULL,
        remote_jid VARCHAR(255) NOT NULL,
        contact_id INTEGER,
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS message_mappings (
        message_id VARCHAR(255) PRIMARY KEY,
        chatwoot_message_id INTEGER NOT NULL,
        conversation_id INTEGER NOT NULL,
        instance VARCHAR(255) NOT NULL,
        direction VARCHAR(50) NOT NULL
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS media_assets (
        id SERIAL PRIMARY KEY,
        instance VARCHAR(255) NOT NULL,
        message_id VARCHAR(255) NOT NULL,
        conversation_id INTEGER,
        remote_jid VARCHAR(255),
        mimetype VARCHAR(255),
        filename VARCHAR(255),
        size_bytes INTEGER,
        sha256 VARCHAR(255),
        storage_path_or_url TEXT,
        chatwoot_attachment_id INTEGER,
        status VARCHAR(50) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW(),
        CONSTRAINT unique_media_entry UNIQUE(instance, message_id, sha256)
      );
    `);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
};

/** Fail-fast schema version check against the migrations ledger. */
export async function getAppliedSchemaVersion(): Promise<number> {
  try {
    const res = await pool.query('SELECT MAX(version) AS v FROM schema_migrations');
    return Number(res.rows[0]?.v ?? 0);
  } catch {
    return 0;
  }
}

export async function verifySchemaVersion(expected: number = config.expectedSchemaVersion): Promise<void> {
  const applied = await getAppliedSchemaVersion();
  if (applied < expected) {
    throw new Error(
      `ERR_SCHEMA_VERSION: applied=${applied} expected>=${expected}. Run migrations (npm run migrate) before starting.`,
    );
  }
}
