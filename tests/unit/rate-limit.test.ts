import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter, clientIp } from '../../src/security/rate-limit';

test('RateLimiter allows burst then blocks within window', () => {
  const rl = new RateLimiter({ max: 3, windowMs: 60_000 });
  assert.equal(rl.allow('a', 0), true);
  assert.equal(rl.allow('a', 1), true);
  assert.equal(rl.allow('a', 2), true);
  assert.equal(rl.allow('a', 3), false);
  assert.equal(rl.allow('b', 3), true); // independent keys
  assert.equal(rl.allow('a', 60_001), true); // window reset
});

test('clientIp honors X-Forwarded-For only behind trusted proxy', () => {
  assert.equal(clientIp('1.2.3.4, 5.6.7.8', '9.9.9.9', true), '1.2.3.4');
  assert.equal(clientIp('1.2.3.4', '9.9.9.9', false), '9.9.9.9');
  assert.equal(clientIp(undefined, undefined, true), 'unknown');
});
