import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvolutionApiNormalizer } from '../../src/providers/evolution-api/normalizer';

/**
 * §17: voice-note classification prefers the canonical provider signal
 * (ptt flag / pttMessage node). MIME is a fallback, never the sole inference.
 */
const base = (message: Record<string, unknown>) => ({
  event: 'messages-upsert',
  instance: 'cvgbot',
  data: {
    key: { id: 'M1', remoteJid: '5511999998888@s.whatsapp.net', fromMe: false },
    pushName: 'Ana',
    messageTimestamp: 1700000000,
    message,
  },
});

test('voice: explicit ptt flag wins over MIME', () => {
  const v = EvolutionApiNormalizer.normalize(base({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true } }));
  assert.equal(v?.type, 'voice');
  const a = EvolutionApiNormalizer.normalize(
    base({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: false } }),
  );
  assert.equal(a?.type, 'audio'); // OGG regular audio stays audio (§17)
});

test('voice: dedicated pttMessage node classifies as voice', () => {
  const v = EvolutionApiNormalizer.normalize(base({ pttMessage: { mimetype: 'audio/ogg', ptt: true } }));
  assert.equal(v?.type, 'voice');
});

test('voice: MPEG audio without ptt flag is plain audio', () => {
  const a = EvolutionApiNormalizer.normalize(base({ audioMessage: { mimetype: 'audio/mpeg' } }));
  assert.equal(a?.type, 'audio');
});

test('voice: OGG without any ptt signal falls back to audio (MIME fallback documented)', () => {
  const a = EvolutionApiNormalizer.normalize(base({ audioMessage: { mimetype: 'audio/ogg' } }));
  assert.equal(a?.type, 'audio');
});

test('voice: media metadata preserved for audio/voice', () => {
  const v = EvolutionApiNormalizer.normalize(
    base({ audioMessage: { mimetype: 'audio/ogg', ptt: true, fileLength: 1234, url: 'https://x/y.ogg' } }),
  );
  assert.equal(v?.media?.mimeType, 'audio/ogg');
  assert.equal(v?.media?.sizeBytes, 1234);
});
