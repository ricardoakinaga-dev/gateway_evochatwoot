#!/usr/bin/env ts-node
/** CLI: migrate | verify-schema — reuses app config + logging. */
import { migrate, currentVersion } from '../services/migration.runner';
import { config } from '../config';
import { closePool } from '../services/pg';

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'migrate';
  if (cmd === 'migrate') {
    const { applied, skipped } = await migrate();
    const version = await currentVersion();
    console.log(JSON.stringify({ applied, skipped, version }));
  } else if (cmd === 'verify-schema') {
    const version = await currentVersion();
    if (version < config.expectedSchemaVersion) {
      console.error(`SCHEMA MISMATCH: applied=${version} expected>=${config.expectedSchemaVersion}`);
      process.exit(2);
    }
    console.log(JSON.stringify({ ok: true, version }));
  } else {
    console.error(`unknown command: ${cmd} (use: migrate | verify-schema)`);
    process.exit(1);
  }
  await closePool();
}

main().catch(async (e) => {
  console.error('migration CLI failed:', (e as Error).message);
  try {
    await closePool();
  } catch {
    /* noop */
  }
  process.exit(1);
});
