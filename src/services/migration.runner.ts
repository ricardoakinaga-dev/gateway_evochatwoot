/**
 * Deterministic migration runner: versioned, ordered, transactional per file,
 * observable, fail-fast. Ledger table: schema_migrations(version, name).
 */
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { pool } from '../services/pg';

export interface MigrationFile {
  version: number;
  name: string;
  filename: string;
}

export function discoverMigrations(dir?: string): MigrationFile[] {
  const d = dir ?? path.join(__dirname, '..', 'db', 'migrations');
  const files = readdirSync(d)
    .filter((f) => /^\d{3}_.*\.sql$/.test(f))
    .sort();
  return files.map((filename) => ({
    version: parseInt(filename.slice(0, 3), 10),
    name: filename.slice(4, -4),
    filename: path.join(d, filename),
  }));
}

export async function getAppliedVersions(): Promise<number[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const res = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
  return res.rows.map((r) => Number(r.version));
}

export async function migrate(dir?: string): Promise<{ applied: number[]; skipped: number[] }> {
  const files = discoverMigrations(dir);
  const appliedSet = new Set(await getAppliedVersions());
  const applied: number[] = [];
  const skipped: number[] = [];
  for (const f of files) {
    if (appliedSet.has(f.version)) {
      skipped.push(f.version);
      continue;
    }
    const sql = readFileSync(f.filename, 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
        f.version,
        f.name,
      ]);
      await client.query('COMMIT');
      applied.push(f.version);
      console.log(`[migrate] applied ${String(f.version).padStart(3, '0')}_${f.name}`);
    } catch (e) {
      await client.query('ROLLBACK');
      console.error(`[migrate] FAILED ${f.filename}:`, (e as Error).message);
      throw e;
    } finally {
      client.release();
    }
  }
  return { applied, skipped };
}

export async function currentVersion(): Promise<number> {
  const versions = await getAppliedVersions();
  return versions.length === 0 ? 0 : Math.max(...versions);
}
