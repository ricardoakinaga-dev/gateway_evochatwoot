import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { requirePg, requireRedis, uid } from './helpers';
import { query } from '../../src/services/pg';
import { AuditService } from '../../src/services/audit.service';
import { DITService } from '../../src/services/dlq.service';

const OPERATOR = 'test-operator-token-1234567890';
const ADMIN = 'test-admin-token-1234567890';

/**
 * §36/§37 (real PG; Redis only for the requeue path): terminal failure →
 * deadletter row → operator list (no raw payloads) → audited replay with
 * actor/note/replay_id → deterministic repeat. Plus: force requires admin.
 */
async function seedRaw(status = 'failed'): Promise<string> {
  return AuditService.createEvent({
    provider: 'evolution-api',
    event_type: 'WA_INBOUND',
    instance: 'cvgbot',
    message_id: uid('wamid'),
    remote_jid: '5511999998888@s.whatsapp.net',
    payload_raw: { event: 'messages-upsert', garbage: true },
    correlation_id: uid('cid'),
    status,
  });
}

test('dlq: write → list (no payload_raw) → replay rejected pre-enqueue is deterministic', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const rawId = await seedRaw();
  const dlqId = await DITService.writeDeadLetter(rawId, { message: 'boom' });
  const items = await DITService.listItems(10, 0);
  const found = items.find((i) => String(i['dlq_id']) === dlqId);
  assert.ok(found, 'deadletter must be listable');
  assert.ok(!('payload_raw' in (found as Record<string, unknown>)), 'list must never expose raw payloads');
  // Garbage payload cannot renormalize: deterministic failure, twice.
  const r1 = await DITService.replay(dlqId, 'requeue', false, 'test note', 'ops:operator');
  const r2 = await DITService.replay(dlqId, 'requeue', false, 'test note', 'ops:operator');
  assert.equal(r1['status'], 'failed');
  assert.equal(r2['status'], 'failed');
  assert.equal(r1['reason'], 'cannot_renormalize');
});

test('dlq: replay of renormalizable event requeues with audit (needs Redis)', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  if (!(await requireRedis(t))) return;
  const rawId = await AuditService.createEvent({
    provider: 'evolution-api',
    event_type: 'WA_INBOUND',
    instance: 'cvgbot',
    message_id: uid('wamid'),
    remote_jid: '5511999998888@s.whatsapp.net',
    payload_raw: {
      event: 'messages-upsert',
      instance: 'cvgbot',
      data: {
        key: { id: uid('wamid'), remoteJid: '5511999998888@s.whatsapp.net', fromMe: false },
        message: { conversation: 'replay me' },
        messageTimestamp: 1700000000,
      },
    },
    correlation_id: uid('cid'),
    status: 'failed',
  });
  const dlqId = await DITService.writeDeadLetter(rawId, { message: 'boom' });
  const r = await DITService.replay(dlqId, 'requeue', false, 'root cause fixed', 'ops:operator');
  assert.equal(r['status'], 'requeued');
  assert.ok(typeof r['replay_id'] === 'string' && (r['replay_id'] as string).length > 0);
  const audit = await query(`SELECT actor, note, force, result FROM replay_audit WHERE dlq_id=$1`, [dlqId]);
  assert.equal(audit.rowCount, 1);
  assert.equal((audit.rows[0] as { actor: string }).actor, 'ops:operator');
  assert.equal((audit.rows[0] as { result: string }).result, 'requeued');
  // Second replay of the same item: deterministic (requeues again — jobs stay
  // idempotent via atomic inbound claim; or skipped once processed).
  const r2 = await DITService.replay(dlqId, 'requeue', false, 'again', 'ops:operator');
  assert.ok(r2['status'] === 'requeued' || r2['status'] === 'skipped_already_processed');
});

test('dlq: HTTP layer — force requires admin, note required, invalid rejected', async () => {
  const { observabilityRoutes } = await import('../../src/routes/observability.routes');
  const app = Fastify();
  await app.register(observabilityRoutes);
  const post = async (body: Record<string, unknown>, token?: string): Promise<{ statusCode: number; body: string }> => {
    const res = await app.inject({
      method: 'POST',
      url: '/dlq/replay',
      payload: JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    return res as unknown as { statusCode: number; body: string };
  };
  // No/invalid body.
  assert.equal((await post({})).statusCode, 400);
  // Operator + force → 403 (admin only).
  const forced = await post({ id: uid('x'), force: true, note: 'need force' }, OPERATOR);
  assert.equal(forced.statusCode, 403);
  // Admin without note → 400 (only reachable when tokens are configured;
  // otherwise auth fails closed first with 403 — also acceptable).
  const { getOpsTokenRoles } = await import('../../src/config');
  const tokensConfigured = Object.keys(getOpsTokenRoles()).length > 0;
  const noNote = await post({ id: uid('x'), force: true }, ADMIN);
  assert.ok(noNote.statusCode === (tokensConfigured ? 400 : 403), `got ${noNote.statusCode}`);
  // Unknown id + admin → 404 (proves auth passed, lookup ran; needs PG — if down, 500 is acceptable infra signal).
  const missing = await post({ id: uid('missing'), note: 'test' }, ADMIN);
  assert.ok(
    tokensConfigured ? [404, 500].includes(missing.statusCode) : missing.statusCode === 403,
    `got ${missing.statusCode} (tokensConfigured=${tokensConfigured})`,
  );
  await app.close();
});

test('dlq: HTTP layer — operator replay allowed (non-force)', async (t: TestContext) => {
  if (!(await requirePg(t))) return;
  const { getOpsTokenRoles } = await import('../../src/config');
  if (Object.keys(getOpsTokenRoles()).length === 0) {
    t.skip('OPS_TOKENS_JSON not configured — set in test:integration script');
    return;
  }
  const { observabilityRoutes } = await import('../../src/routes/observability.routes');
  const app = Fastify();
  await app.register(observabilityRoutes);
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/dlq/replay',
      payload: { id: uid('missing'), note: 'operator retry' },
      headers: { authorization: `Bearer ${OPERATOR}` },
    });
    assert.ok([404, 500].includes(res.statusCode), `got ${res.statusCode}`);
  } finally {
    await app.close();
  }
});
