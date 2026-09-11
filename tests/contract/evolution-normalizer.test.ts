import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvolutionApiNormalizer } from '../../src/providers/evolution-api/normalizer';

const base = (message: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  event: 'messages-upsert',
  instance: 'cvgbot',
  data: {
    key: { id: 'MSG1', remoteJid: '5511999998888@s.whatsapp.net', fromMe: false },
    pushName: 'Maria',
    messageTimestamp: 1700000000,
    message,
    ...extra,
  },
});

test('contract: text inbound (conversation)', () => {
  const c = EvolutionApiNormalizer.normalize(base({ conversation: 'Olá!' }));
  assert.equal(c?.type, 'text');
  assert.equal(c?.text, 'Olá!');
  assert.equal(c?.phone, '+5511999998888');
  assert.equal(c?.direction, 'inbound');
  assert.equal(c?.provider, 'evolution-api');
});

test('contract: text inbound (extendedText with quote)', () => {
  const c = EvolutionApiNormalizer.normalize(
    base({ extendedTextMessage: { text: 'resposta', contextInfo: { stanzaId: 'Q1' } } }),
  );
  assert.equal(c?.type, 'text');
  assert.equal(c?.quotedMessageId, 'Q1');
});

test('contract: image inbound with caption + metadata', () => {
  const c = EvolutionApiNormalizer.normalize(
    base({ imageMessage: { caption: 'nota', mimetype: 'image/jpeg', fileLength: 42, url: 'https://x/y' } }),
  );
  assert.equal(c?.type, 'image');
  assert.equal(c?.media?.mimeType, 'image/jpeg');
  assert.equal(c?.media?.caption, 'nota');
});

test('contract: audio vs voice (ptt) distinction', () => {
  const audio = EvolutionApiNormalizer.normalize(base({ audioMessage: { mimetype: 'audio/mpeg', ptt: false } }));
  assert.equal(audio?.type, 'audio');
  const voice = EvolutionApiNormalizer.normalize(
    base({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true } }),
  );
  assert.equal(voice?.type, 'voice');
});

test('contract: video inbound', () => {
  const c = EvolutionApiNormalizer.normalize(base({ videoMessage: { caption: 'v', mimetype: 'video/mp4' } }));
  assert.equal(c?.type, 'video');
});

test('contract: document inbound', () => {
  const c = EvolutionApiNormalizer.normalize(
    base({ documentMessage: { fileName: 'boleto.pdf', mimetype: 'application/pdf', caption: 'segue' } }),
  );
  assert.equal(c?.type, 'document');
  assert.equal(c?.media?.filename, 'boleto.pdf');
});

test('contract: reaction / location / contact typed', () => {
  assert.equal(EvolutionApiNormalizer.normalize(base({ reactionMessage: { text: '👍' } }))?.type, 'reaction');
  assert.equal(
    EvolutionApiNormalizer.normalize(base({ locationMessage: { degreesLatitude: -23.5, degreesLongitude: -46.6 } }))
      ?.type,
    'location',
  );
  assert.equal(EvolutionApiNormalizer.normalize(base({ contactMessage: { displayName: 'João' } }))?.type, 'contact');
});

test('contract: receipt event maps to receipt type', () => {
  const c = EvolutionApiNormalizer.normalize({
    event: 'messages.update',
    instance: 'cvgbot',
    data: { key: { id: 'M9', remoteJid: '5511999998888@s.whatsapp.net' }, status: 'READ' },
  });
  assert.equal(c?.type, 'receipt');
  assert.equal(c?.text, 'READ');
});

test('contract: fromMe echo is outbound + device suffix normalized', () => {
  const c = EvolutionApiNormalizer.normalize({
    event: 'messages-upsert',
    instance: 'cvgbot',
    data: {
      key: { id: 'M2', remoteJid: '5511999998888:12@s.whatsapp.net', fromMe: true },
      message: { conversation: 'eu mesma' },
      messageTimestamp: 1700000000,
    },
  });
  assert.equal(c?.direction, 'outbound');
  assert.equal(c?.remoteJid, '5511999998888@s.whatsapp.net');
});

test('contract: unknown message never crashes → unknown/unsupported', () => {
  const c = EvolutionApiNormalizer.normalize(base({ stickerMessage: { foo: 1 } }));
  assert.ok(c?.type === 'unknown' || c?.type === 'unsupported');
  const call = EvolutionApiNormalizer.normalize(base({ callLogMessage: {} }));
  assert.equal(call?.type, 'unsupported');
});

test('contract: malformed events → null (ignored, not crash)', () => {
  assert.equal(EvolutionApiNormalizer.normalize(null), null);
  assert.equal(EvolutionApiNormalizer.normalize({}), null);
  assert.equal(EvolutionApiNormalizer.normalize({ event: 'messages-upsert', data: {} }), null);
  assert.equal(EvolutionApiNormalizer.normalize({ event: 'connection.update', instance: 'x', data: {} }), null);
});
