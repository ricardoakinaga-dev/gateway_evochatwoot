import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGatewayOrigin, isOutboundEligible } from '../../src/services/chatwoot.service';

test('gateway-origin marker blocks loop re-entry', () => {
  const base = {
    event: 'message_created',
    id: 1,
    message_type: 'outgoing',
    content: 'hi',
    conversation: { id: 10 },
    sender: { type: 'user' },
  };
  assert.equal(isOutboundEligible({ ...base, content_attributes: { source: 'cvg-gateway' } }).eligible, false);
  assert.equal(isOutboundEligible({ ...base, private_meta: { gateway_origin: true } }).eligible, false);
  assert.equal(isOutboundEligible(base).eligible, true);
});

test('agent/bot senders, private notes, incoming never send to WhatsApp', () => {
  const base = { event: 'message_created', id: 2, message_type: 'outgoing', content: 'hi', conversation: { id: 10 } };
  assert.equal(isOutboundEligible({ ...base, sender: { type: 'agent' } }).eligible, false);
  assert.equal(isOutboundEligible({ ...base, private: true }).eligible, false);
  assert.equal(isOutboundEligible({ ...base, message_type: 'incoming' }).eligible, false);
  assert.equal(isOutboundEligible({ ...base, event: 'conversation_updated' }).eligible, false);
  assert.equal(isOutboundEligible({ ...base, content: '   ', attachments: [] }).eligible, false);
  assert.equal(isOutboundEligible({ ...base, content: '', attachments: [{ file_type: 'image' }] }).eligible, true);
});

test('isGatewayOrigin reads both meta locations', () => {
  assert.equal(isGatewayOrigin({ content_attributes: { source: 'cvg-gateway' } }), true);
  assert.equal(isGatewayOrigin({ private_meta: { source: 'cvg-gateway' } }), true);
  assert.equal(isGatewayOrigin({ content_attributes: { source: 'other' } }), false);
  assert.equal(isGatewayOrigin({}), false);
});
