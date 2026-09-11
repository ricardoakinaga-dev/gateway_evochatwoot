import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phoneFromJid, toProviderNumber } from '../../src/domain/identifiers';

/** §18: one normalized path for JID → phone / provider digits. */
test('phoneFromJid handles device suffixes and rejects non-numbers', () => {
  assert.equal(phoneFromJid('5511999998888@s.whatsapp.net'), '+5511999998888');
  assert.equal(phoneFromJid('5511999998888:12@s.whatsapp.net'), '+5511999998888');
  assert.equal(phoneFromJid('5511999998888.7@s.whatsapp.net'), '+5511999998888');
  assert.equal(phoneFromJid('status@broadcast'), null);
  assert.equal(phoneFromJid('not-a-jid'), null);
});

test('toProviderNumber prefers normalized digits, falls back safely', () => {
  assert.equal(toProviderNumber('5511999998888@s.whatsapp.net'), '5511999998888');
  assert.equal(toProviderNumber('5511999998888:3@s.whatsapp.net'), '5511999998888');
  assert.equal(toProviderNumber('garbage-no-digits-at-all'), '');
});
