import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeJid,
  normalizePhone,
  phoneFromJidUser,
  normalizeContact,
  buildDedupeKey,
  ensureCorrelationId,
  sanitizeFilename,
} from '../../src/domain/identifiers';

test('normalizeJid strips device suffix and lowercases server', () => {
  assert.deepEqual(normalizeJid('5511999998888:12@s.whatsapp.net'), {
    user: '5511999998888',
    server: 's.whatsapp.net',
    normalized: '5511999998888@s.whatsapp.net',
  });
  assert.deepEqual(normalizeJid('5511999998888.7@S.WHATSAPP.NET')?.normalized, '5511999998888@s.whatsapp.net');
});

test('normalizeJid rejects garbage', () => {
  assert.equal(normalizeJid(''), null);
  assert.equal(normalizeJid('no-at-sign'), null);
  assert.equal(normalizeJid('@s.whatsapp.net'), null);
  assert.equal(normalizeJid(123 as unknown as string), null);
});

test('normalizePhone enforces E.164 digit bounds', () => {
  assert.equal(normalizePhone('+55 (11) 99999-8888'), '+5511999998888');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone('1'.repeat(16)), null);
  assert.equal(normalizePhone(null), null);
});

test('phoneFromJidUser only for digit users', () => {
  assert.equal(phoneFromJidUser('5511999998888'), '+5511999998888');
  assert.equal(phoneFromJidUser('status'), null);
  assert.equal(phoneFromJidUser('12345'), null);
});

test('normalizeContact combines JID + phone', () => {
  assert.deepEqual(normalizeContact('5511999998888@s.whatsapp.net'), {
    remoteJid: '5511999998888@s.whatsapp.net',
    phone: '+5511999998888',
  });
  assert.equal(normalizeContact('nota-jid'), null);
});

test('buildDedupeKey is deterministic, case-insensitive, hashed', () => {
  const a = buildDedupeKey({
    provider: 'evolution-api',
    instance: 'CVGBot',
    id: 'ABC',
    kind: 'text',
    direction: 'inbound',
  });
  const b = buildDedupeKey({
    provider: 'Evolution-API',
    instance: 'cvgbot',
    id: 'abc',
    kind: 'text',
    direction: 'inbound',
  });
  assert.equal(a, b);
  assert.match(a, /^v1:[0-9a-f]{32}$/);
  const c = buildDedupeKey({
    provider: 'evolution-api',
    instance: 'cvgbot',
    id: 'ABD',
    kind: 'text',
    direction: 'inbound',
  });
  assert.notEqual(a, c);
});

test('ensureCorrelationId validates or mints', () => {
  const uuid = '123e4567-e89b-12d3-a456-426614174000';
  assert.equal(ensureCorrelationId(uuid), uuid);
  assert.match(ensureCorrelationId('!!!'), /^[0-9a-f-]{36}$/);
  assert.match(ensureCorrelationId(undefined), /^[0-9a-f-]{36}$/);
});

test('sanitizeFilename blocks traversal and keeps safe names', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('a/b\\c.jpg'), 'c.jpg');
  assert.equal(sanitizeFilename('meu arquivo (1).PDF'), 'meu_arquivo_1_.PDF');
  assert.equal(sanitizeFilename(''), 'attachment');
  assert.equal(sanitizeFilename('...'), 'attachment');
});
