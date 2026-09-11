#!/usr/bin/env ts-node
/**
 * Maintenance CLI: dlq-summary | cleanup-media-temp | verify-schema | reconcile
 * Safe operational commands reusing app config/logging. No manual SQL needed.
 */
import { query, closePool } from '../services/pg';
import { cleanupTempFiles } from '../infrastructure/media-store';
import { config } from '../config';
import { currentVersion } from '../services/migration.runner';

async function dlqSummary(): Promise<void> {
  const res = await query(`SELECT status, COUNT(*)::int AS c FROM dlq_events GROUP BY status`);
  const depth = await query(
    `SELECT COUNT(*)::int AS total, MIN(created_at) AS oldest FROM dlq_events WHERE status='deadletter'`,
  );
  console.log(JSON.stringify({ byStatus: res.rows, dlq: depth.rows[0] }, null, 2));
}

async function reconcile(): Promise<void> {
  // Report mappings whose conversation may be stale (no lifecycle event, old update).
  const res = await query(
    `SELECT COUNT(*)::int AS mappings,
            COUNT(*) FILTER (WHERE updated_at < NOW() - INTERVAL '30 days')::int AS stale30d
     FROM conversation_mappings`,
  );
  const orphans = await query(
    `SELECT COUNT(*)::int AS media_without_attachment
     FROM media_assets WHERE status NOT IN ('attached','sent') AND created_at < NOW() - INTERVAL '1 day'`,
  );
  console.log(JSON.stringify({ conversations: res.rows[0], media: orphans.rows[0] }, null, 2));
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'help';
  if (cmd === 'dlq-summary') await dlqSummary();
  else if (cmd === 'reconcile') await reconcile();
  else if (cmd === 'cleanup-media-temp') {
    const dir = process.argv[3] ?? `${config.mediaStoragePath}/tmp`;
    const { removed } = await cleanupTempFiles(dir, 24 * 3600 * 1000);
    console.log(JSON.stringify({ removed, dir }));
  } else if (cmd === 'verify-schema') {
    const version = await currentVersion();
    if (version < config.expectedSchemaVersion) {
      console.error(`SCHEMA MISMATCH: applied=${version} expected>=${config.expectedSchemaVersion}`);
      process.exitCode = 2;
    } else {
      console.log(JSON.stringify({ ok: true, version }));
    }
  } else {
    console.log('usage: maintenance <dlq-summary|reconcile|cleanup-media-temp [dir]|verify-schema>');
    process.exitCode = 1;
  }
  await closePool();
}

main().catch(async (e) => {
  console.error('maintenance failed:', (e as Error).message);
  try {
    await closePool();
  } catch {
    /* noop */
  }
  process.exit(1);
});
