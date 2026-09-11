import { test } from 'node:test';
import assert from 'node:assert/strict';
import { metrics, renderMetrics } from '../../src/infrastructure/metrics';

/**
 * §47 audit: forbidden high-cardinality values (phone, JID, message id,
 * conversation id, correlation id, filename) must never reach exposition —
 * scrubbed or dropped by construction.
 */
test('metrics: forbidden label keys are dropped', () => {
  metrics.webhooksReceived.inc({
    provider: 'evolution-api',
    phone: '+5511999998888',
    messageId: 'ABC123',
    correlationId: 'cid-1',
  } as unknown as Record<string, string>);
  const out = renderMetrics();
  assert.ok(!out.includes('+5511999998888'), 'phone leaked into metrics');
  assert.ok(!out.includes('ABC123'), 'message id leaked into metrics');
  assert.ok(!out.includes('cid-1'), 'correlation id leaked into metrics');
});

test('metrics: JID-shaped and filename values never render', () => {
  metrics.jobsProcessed.inc({
    queue: 'inbound',
    outcome: 'success',
    jid: '5511999998888@s.whatsapp.net',
    filename: 'boleto.pdf',
    conversationId: '12345',
  } as unknown as Record<string, string>);
  const out = renderMetrics();
  assert.ok(!out.includes('5511999998888@s.whatsapp.net'), 'jid leaked');
  assert.ok(!out.includes('boleto.pdf'), 'filename leaked');
  assert.ok(out.includes('queue="inbound"'), 'allowed labels still render');
});

test('metrics: allowed low-cardinality labels pass through intact', () => {
  metrics.eventsDuplicate.inc({ provider: 'chatwoot', direction: 'outbound' });
  const out = renderMetrics();
  assert.ok(out.includes('provider="chatwoot"'), 'provider label missing');
});
