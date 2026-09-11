import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { requirePg } from './helpers';
import { query } from '../../src/services/pg';
import { config } from '../../src/config';

/**
 * §51/§52 live: the migrated database really carries the schema the runtime
 * expects — version ledger, intent state machine, constraints, indexes.
 * (Static chain-shape tests live in tests/migration/; this hits a live DB.)
 */
test('migration-live: ledger version meets expected', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const res = await query(`SELECT MAX(version)::int AS v FROM schema_migrations`);
  const v = Number((res.rows[0] as { v: number }).v ?? 0);
  assert.ok(v >= 6, `expected >=6, got ${v}`);
  assert.ok(v >= config.expectedSchemaVersion);
});

test('migration-live: intent table carries crash-window columns + full status check', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const cols = await query(`SELECT column_name FROM information_schema.columns WHERE table_name='outbound_intents'`);
  const names = new Set((cols.rows as Array<{ column_name: string }>).map((r) => r.column_name));
  for (const c of [
    'idempotency_key',
    'status',
    'provider_message_id',
    'provider_accepted_at',
    'uncertain_reason',
    'attempts',
  ]) {
    assert.ok(names.has(c), `outbound_intents missing column ${c}`);
  }
  const chk = await query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='chk_outbound_intent_status'`,
  );
  assert.ok((chk.rowCount ?? 0) > 0, 'intent status check constraint missing');
  const def = String((chk.rows[0] as { def: string }).def);
  for (const s of ['pending', 'claimed', 'sending', 'provider_accepted', 'sent', 'failed', 'uncertain', 'deadletter']) {
    assert.ok(def.includes(s), `check constraint missing status ${s}`);
  }
});

test('migration-live: idempotency tables, keys and indexes exist', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const tables = await query(
    `SELECT table_name FROM information_schema.tables WHERE table_name IN ('inbound_processed','outbound_intents','idempotency_keys','raw_events','dlq_events','replay_audit','media_assets','message_status_updates','schema_migrations')`,
  );
  assert.equal(tables.rowCount, 9);
  const idx = await query(
    `SELECT indexname FROM pg_indexes WHERE indexname IN ('uq_raw_events_provider_identity','uq_conv_provider_instance_jid_inbox','uq_msg_provider_identity','idx_outbound_intents_status_updated')`,
  );
  assert.equal(idx.rowCount, 4);
});

test('migration-live: sample runtime queries execute against migrated schema', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  await query(`SELECT status, provider_message_id, attempts FROM outbound_intents LIMIT 1`);
  await query(`SELECT chatwoot_message_id FROM inbound_processed LIMIT 1`);
  await query(`SELECT status FROM raw_events LIMIT 1`);
});
