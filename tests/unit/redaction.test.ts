import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactObject, maskPhone, maskJid, safeErrorSummary, sanitizeUrlForLog } from '../../src/security/redaction';

test('redactObject strips secrets at any depth, keeps structure', () => {
  const out = redactObject({
    apikey: 'SECRET123',
    nested: { authorization: 'Bearer xyz', ok: 'keep' },
    list: [{ token: 't', v: 1 }],
    buf: Buffer.from('hi'),
  }) as Record<string, unknown>;
  assert.equal(out['apikey'], '[REDACTED]');
  assert.equal((out['nested'] as Record<string, unknown>)['authorization'], '[REDACTED]');
  assert.equal((out['nested'] as Record<string, unknown>)['ok'], 'keep');
  assert.equal(((out['list'] as unknown[])[0] as Record<string, unknown>)['token'], '[REDACTED]');
  assert.equal(out['buf'], '[buffer:2B]');
});

test('redactObject redacts PII (phone/content) by default, opt-out for forensics', () => {
  const logged = redactObject({ phone_number: '+5511999998888', content: 'hello there' }) as Record<string, string>;
  assert.notEqual(logged['phone_number'], '+5511999998888');
  assert.notEqual(logged['content'], 'hello there');
  const stored = redactObject({ phone_number: '+5511999998888' }, { pii: false }) as Record<string, string>;
  assert.equal(stored['phone_number'], '+5511999998888');
});

test('redactObject never throws on hostile input', () => {
  const circular: Record<string, unknown> = {};
  circular['self'] = circular;
  assert.doesNotThrow(() => redactObject(circular));
});

test('maskPhone/maskJid never expose full numbers', () => {
  assert.equal(maskPhone('+5511999998888'), '+55****88');
  assert.ok(!maskJid('5511999998888@s.whatsapp.net').includes('999998888'));
  assert.equal(maskPhone(null), 'unknown');
  assert.equal(maskJid(undefined), 'unknown');
});

test('safeErrorSummary keeps message/code, drops stacks with secrets', () => {
  const err = Object.assign(new Error('boom'), { response: { status: 500, data: { apikey: 'zzz' } } });
  const s = safeErrorSummary(err);
  assert.equal(s['message'], 'boom');
  assert.equal((s['data'] as Record<string, unknown>)['apikey'], '[REDACTED]');
  assert.ok(!JSON.stringify(s).includes('SECRET'));
});

test('sanitizeUrlForLog strips query secrets', () => {
  assert.equal(
    sanitizeUrlForLog('https://x/webhooks/evolution?apikey=SUPERSECRET&other=1'),
    'https://x/webhooks/evolution?apikey=***&other=1',
  );
});

test('sanitizeUrlForLog strips URL authority passwords', () => {
  const sanitized = sanitizeUrlForLog('postgresql://gateway:super-secret@postgres:5432/gateway');
  assert.equal(sanitized.includes('super-secret'), false);
  assert.equal(sanitized, 'postgresql://gateway:REDACTED@postgres:5432/gateway');
});
