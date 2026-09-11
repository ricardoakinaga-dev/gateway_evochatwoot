import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  verifySharedSecret,
  extractHeaderSecret,
  verifyEvolutionWebhook,
  roleSatisfies,
} from '../../src/security/auth';

test('verifySharedSecret uses constant-time comparison semantics', () => {
  assert.equal(verifySharedSecret('abc123', 'abc123'), true);
  assert.equal(verifySharedSecret('abc123', 'abc124'), false);
  assert.equal(verifySharedSecret('short', 'much-longer-secret'), false);
  assert.equal(verifySharedSecret(undefined, 'x'), false);
  assert.equal(verifySharedSecret('x', undefined), false);
  assert.equal(verifySharedSecret('', ''), false);
});

test('extractHeaderSecret prefers gateway header, supports bearer', () => {
  assert.deepEqual(extractHeaderSecret({ 'x-cvg-webhook-secret': 's1' }), { secret: 's1', source: 'header' });
  assert.deepEqual(extractHeaderSecret({ apikey: 'k' }), { secret: 'k', source: 'header' });
  assert.deepEqual(extractHeaderSecret({ authorization: 'Bearer tok123' }), {
    secret: 'tok123',
    source: 'authorization',
  });
  assert.deepEqual(extractHeaderSecret({}), {});
  assert.deepEqual(extractHeaderSecret({ authorization: ['Bearer a', 'Bearer b'] }), {
    secret: 'a',
    source: 'authorization',
  });
});

test('verifyEvolutionWebhook: header-first, legacy query opt-in', () => {
  const expected = 'supersecret';
  assert.equal(
    verifyEvolutionWebhook({ headers: { 'x-cvg-webhook-secret': 'supersecret' }, expected, allowLegacyQuery: false })
      .ok,
    true,
  );
  assert.equal(
    verifyEvolutionWebhook({ headers: {}, queryKey: 'supersecret', expected, allowLegacyQuery: false }).ok,
    false,
  );
  const legacy = verifyEvolutionWebhook({ headers: {}, queryKey: 'supersecret', expected, allowLegacyQuery: true });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.source, 'legacy-query');
  assert.equal(verifyEvolutionWebhook({ headers: {}, expected, allowLegacyQuery: true }).reason, 'missing_secret');
  assert.equal(verifyEvolutionWebhook({ headers: { apikey: 'wrong' }, expected, allowLegacyQuery: false }).ok, false);
});

test('roleSatisfies ranks health < ops < operator < admin', () => {
  assert.equal(roleSatisfies('admin', 'operator'), true);
  assert.equal(roleSatisfies('operator', 'admin'), false);
  assert.equal(roleSatisfies('operator', 'operator'), true);
  assert.equal(roleSatisfies('ops-reader', 'operator'), false);
  assert.equal(roleSatisfies('health-reader', 'health-reader'), true);
});
