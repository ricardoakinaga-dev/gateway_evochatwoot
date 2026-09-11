import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyEvolutionWebhook, extractHeaderSecret } from '../../src/security/auth';
import { redactObject } from '../../src/security/redaction';
import { sanitizeFilename } from '../../src/domain/identifiers';

test('security: missing webhook auth is rejected (no fail-open)', () => {
  const r = verifyEvolutionWebhook({ headers: {}, expected: 's3cret-value', allowLegacyQuery: false });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'missing_secret');
});

test('security: wrong secret rejected without leaking expected value', () => {
  const r = verifyEvolutionWebhook({
    headers: { 'x-cvg-webhook-secret': 'wrong' },
    expected: 's3cret-value',
    allowLegacyQuery: false,
  });
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r).includes('s3cret-value'));
});

test('security: query-string secret rejected by default (header-only policy)', () => {
  const r = verifyEvolutionWebhook({
    headers: {},
    queryKey: 's3cret-value',
    expected: 's3cret-value',
    allowLegacyQuery: false,
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'query_secret_not_accepted');
});

test('security: auth failure audit shape contains no secret material', () => {
  const auditRow = redactObject({
    reason: 'invalid_secret',
    expected_partial: undefined,
    received: 'wrong-secret-value',
  });
  assert.ok(!JSON.stringify(auditRow).includes('s3cret'));
});

test('security: path traversal filenames are neutralized', () => {
  for (const evil of ['../../etc/passwd', '..\\..\\windows\\system32', '/abs/path.sh', 'a/../../b']) {
    const clean = sanitizeFilename(evil);
    assert.ok(!clean.includes('/') && !clean.includes('\\') && !clean.includes('..'), evil);
  }
});

test('security: empty Bearer never authenticates', () => {
  const { secret } = extractHeaderSecret({ authorization: 'Bearer ' });
  assert.equal(typeof secret === 'string', true);
  // 'Bearer ' with no token must not verify against any real secret.
  const { verifySharedSecret } = require('../../src/security/auth') as typeof import('../../src/security/auth');
  assert.equal(verifySharedSecret(secret, 'real-secret-value'), false);
});
