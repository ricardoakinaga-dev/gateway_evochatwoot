import test from 'node:test';
import assert from 'node:assert/strict';
import { deskOutboundSchema } from '../../src/validation/schemas';

const valid = {
  contract_version: '1.0.0',
  event_type: 'DESK_OUTBOUND',
  event_id: 'msg-123',
  occurred_at: '2026-09-12T16:00:00.000Z',
  tenant: 'cvg',
  provider: 'connect-desk',
  channel: 'whatsapp',
  payload: {
    instance: 'cvg-local',
    conversationId: '6bd7d1d8-7f53-4800-ab26-113bcc16a83e',
    messageId: 'b728af17-fef6-477e-9366-421df0130396',
    remoteJid: '5511999999999@s.whatsapp.net',
    content: 'Resposta do secretário',
    senderType: 'bot',
  },
} as const;

test('contract: accepts a Connect Desk outbound command with UUID identifiers', () => {
  assert.equal(deskOutboundSchema.safeParse(valid).success, true);
});

test('contract: requires a stable message id and a known sender type', () => {
  const invalid = { ...valid, payload: { ...valid.payload, messageId: '', senderType: 'contact' } };
  assert.equal(deskOutboundSchema.safeParse(invalid).success, false);
});

test('contract: accepts at most one validated attachment', () => {
  const attachment = { url: 'https://example.test/image.png', file_type: 'image' };
  const invalid = { ...valid, payload: { ...valid.payload, attachments: [attachment, attachment] } };
  assert.equal(deskOutboundSchema.safeParse(invalid).success, false);
});
