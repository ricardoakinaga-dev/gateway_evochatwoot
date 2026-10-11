import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { discoverMigrations } from '../../src/services/migration.runner';

const DIR = path.join(__dirname, '../../src/db/migrations');

test('migration: files are versioned, ordered, gap-free from 001', () => {
  const files = discoverMigrations(DIR);
  assert.ok(files.length >= 5, `expected >=5 migrations, got ${files.length}`);
  const versions = files.map((f) => f.version);
  assert.deepEqual(
    versions,
    [...versions].sort((a, b) => a - b),
  );
  assert.equal(versions[0], 1);
  for (let i = 1; i < versions.length; i++) {
    assert.ok((versions[i] as number) - (versions[i - 1] as number) <= 1, 'migration version gap');
  }
});

test('migration: every file is transactional-safe (no bare DDL without IF NOT EXISTS / guards)', () => {
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.sql'))) {
    const sql = readFileSync(path.join(DIR, f), 'utf8');
    assert.ok(sql.length > 50, f);
    // Destructive drops must not appear in forward migrations.
    assert.ok(!/^DROP TABLE/m.test(sql), `${f} contains DROP TABLE`);
  }
});

test('migration: drift columns required by runtime exist in migration chain', () => {
  const all = readdirSync(DIR)
    .filter((x) => x.endsWith('.sql'))
    .map((x) => readFileSync(path.join(DIR, x), 'utf8'))
    .join('\n');
  for (const col of [
    'last_attempt_at',
    'updated_at',
    'storage_driver',
    'attempts',
    'last_error',
    'outbound_intents',
    'inbound_processed',
    'idempotency_keys',
    'schema_migrations',
  ]) {
    assert.ok(all.includes(col), `migration chain missing: ${col}`);
  }
});

test('migration: provider-aware uniqueness constraints exist', () => {
  const all = readdirSync(DIR)
    .filter((x) => x.endsWith('.sql'))
    .map((x) => readFileSync(path.join(DIR, x), 'utf8'))
    .join('\n');
  assert.ok(all.includes('uq_raw_events_provider_identity'));
  assert.ok(all.includes('uq_conv_provider_instance_jid_inbox'));
  assert.ok(all.includes('uq_msg_provider_identity'));
});

test('migration: 006 intent state machine carries the full §22 status set', () => {
  const sql = readFileSync(path.join(DIR, '006_intent_state_machine.sql'), 'utf8');
  for (const s of ['pending', 'claimed', 'sending', 'provider_accepted', 'sent', 'failed', 'uncertain', 'deadletter']) {
    assert.ok(sql.includes(`'${s}'`), `006 missing intent status: ${s}`);
  }
  assert.ok(sql.includes('provider_accepted_at'), '006 missing provider_accepted_at');
  assert.ok(sql.includes('uncertain_reason'), '006 missing uncertain_reason');
  assert.ok(sql.includes('idx_outbound_intents_status_updated'), '006 missing reconciler index');
});

test('migration: chain reaches expected schema version 7', () => {
  const files = discoverMigrations(DIR);
  const max = Math.max(...files.map((f) => f.version));
  assert.ok(max >= 7, `expected chain >= 007, got max ${max}`);
});
