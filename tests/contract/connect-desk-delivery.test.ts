import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeskInboundEvent } from '../../src/services/desk.service';
import type { CanonicalMessage } from '../../src/domain/canonical';

function message(overrides: Partial<CanonicalMessage> = {}): CanonicalMessage {
  return {
    eventId: 'event-1',
    provider: 'evolution-api',
    providerInstanceId: 'cvg-local',
    providerMessageId: 'wamid-1',
    direction: 'inbound',
    remoteJid: '5511999998888@s.whatsapp.net',
    phone: '+5511999998888',
    pushName: 'Teste CVG',
    fromMe: false,
    type: 'text',
    text: 'Olá',
    timestamp: '2026-09-12T15:00:00.000Z',
    ...overrides,
  };
}

test('contract: Gateway maps canonical Evolution text to Connect Desk WA_INBOUND', () => {
  const event = buildDeskInboundEvent(message(), 'correlation-1');
  assert.equal(event.event_type, 'WA_INBOUND');
  assert.equal(event.provider, 'evolutionapi');
  assert.equal(event.payload.messageId, 'wamid-1');
  assert.equal(event.payload.remoteJid, '5511999998888@s.whatsapp.net');
  assert.equal(event.payload.text, 'Olá');
  assert.equal(event.payload.timestamp, 1789225200);
});

test('contract: voice/contact types and empty media content remain acceptable to Desk', () => {
  const voice = buildDeskInboundEvent(message({ type: 'voice', text: undefined }), 'correlation-2');
  const contact = buildDeskInboundEvent(message({ type: 'contact', text: 'Maria' }), 'correlation-3');
  assert.equal(voice.payload.type, 'audio');
  assert.equal(voice.payload.text, '[voice]');
  assert.equal(contact.payload.type, 'contacts');
});
