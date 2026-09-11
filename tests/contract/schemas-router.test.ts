import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatwootWebhookSchema, evolutionWebhookSchema, dlqReplaySchema } from '../../src/validation/schemas';
import { ProviderRouter } from '../../src/providers/router';
import type { WhatsAppProvider } from '../../src/providers/contracts';

const stubProvider = (name: string): WhatsAppProvider =>
  ({
    name,
    capabilities: () => ({
      text: true,
      image: false,
      audio: false,
      voice: false,
      video: false,
      document: false,
      reply: false,
      reaction: false,
      location: false,
      contact: false,
      receipts: false,
    }),
    sendText: async () => ({ accepted: true }),
    sendImage: async () => ({ accepted: true }),
    sendAudio: async () => ({ accepted: true }),
    sendVoice: async () => ({ accepted: true }),
    sendVideo: async () => ({ accepted: true }),
    sendDocument: async () => ({ accepted: true }),
    downloadMedia: async () => null,
    getInstanceStatus: async (instance: string) => ({ instance, state: 'open', connected: true }),
    verifyWebhook: async () => true,
    normalizeWebhook: async () => null,
  }) as unknown as WhatsAppProvider;

test('contract: provider router explicit selection, no hidden failover', () => {
  const r = new ProviderRouter('evolution-api');
  r.register(stubProvider('evolution-api'));
  assert.equal(r.current().name, 'evolution-api');
  assert.deepEqual(r.names(), ['evolution-api']);
  assert.throws(() => r.get('evolution-go'), /ERR_PROVIDER_NOT_FOUND/);
  // Registering a future provider does not change the default route.
  r.register(stubProvider('evolution-go'));
  assert.equal(r.current().name, 'evolution-api');
  assert.equal(r.get('evolution-go').name, 'evolution-go');
});

test('contract: chatwoot webhook fixtures parse robustly', () => {
  const outgoing = {
    event: 'message_created',
    id: 5,
    message_type: 'outgoing',
    content: 'oi',
    private: false,
    sender: { type: 'user' },
    conversation: { id: 10, inbox_id: 1 },
    inbox: { id: 1 },
    account: { id: 1 },
  };
  assert.equal(chatwootWebhookSchema.safeParse(outgoing).success, true);

  const privateNote = { ...outgoing, private: true };
  assert.equal(chatwootWebhookSchema.safeParse(privateNote).success, true);

  const agent = { ...outgoing, sender: { type: 'agent' } };
  assert.equal(chatwootWebhookSchema.safeParse(agent).success, true);

  const attachment = { ...outgoing, content: '', attachments: [{ file_type: 'image' }] };
  assert.equal(chatwootWebhookSchema.safeParse(attachment).success, true);

  // Missing phone / unknown inbox still parse (routing handles policy, not schema).
  const noPhone = { ...outgoing, conversation: { id: 10 } };
  assert.equal(chatwootWebhookSchema.safeParse(noPhone).success, true);
});

test('contract: evolution envelope requires event shape, tolerates unknown fields', () => {
  assert.equal(
    evolutionWebhookSchema.safeParse({ event: 'messages-upsert', data: {}, future_field: { x: 1 } }).success,
    true,
  );
  assert.equal(evolutionWebhookSchema.safeParse({ garbage: 1 }).success, false);
  // Oversized strings rejected.
  assert.equal(evolutionWebhookSchema.safeParse({ event: 'x'.repeat(200), data: {} }).success, false);
});

test('contract: replay request schema enforces justification shape', () => {
  assert.equal(dlqReplaySchema.safeParse({ id: 'a', note: 'ok?' }).success, true);
  assert.equal(dlqReplaySchema.safeParse({}).success, false);
  assert.equal(dlqReplaySchema.safeParse({ id: 'a', force: true }).success, true);
});
