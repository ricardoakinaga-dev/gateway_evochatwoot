import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inboxForInstance } from '../../src/services/instance-map.service';
import { getAllowedAccountIds } from '../../src/config';

/**
 * §57/§58 logic level: forged-but-authenticated webhooks with unexpected
 * account/inbox, and valid-secret/unknown-instance, must resolve to reject.
 * (Full HTTP wiring is covered by the integration suite with a live DB.)
 */
test('allowlist: unknown instance resolves to no inbox (safe ignore)', () => {
  assert.equal(inboxForInstance('no-such-instance'), null);
});

test('allowlist: configured instance resolves (test env map {"cvgbot":1})', () => {
  assert.equal(inboxForInstance('cvgbot'), 1);
});

test('allowlist: account allowlist defaults to configured account', () => {
  const allowed = getAllowedAccountIds();
  assert.ok(allowed.includes(1), `expected 1 in ${JSON.stringify(allowed)}`);
  assert.equal(allowed.includes(424242), false);
});
