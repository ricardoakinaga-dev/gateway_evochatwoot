/**
 * Webhook ingress: Evolution API + Chatwoot.
 * Order per request: rate-limit → authenticate → validate → normalize →
 * allowlist → persist (durable) → dedupe (redis fast + postgres durable) →
 * enqueue → ack. Unknown/unsupported events are audited, never crash, and do
 * not flood the DLQ by default.
 */
import type { FastifyInstance } from 'fastify';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config';
import { AuditService } from '../services/audit.service';
import { DedupeService } from '../services/dedupe.service';
import { QueueService } from '../services/queue.service';
import { EvolutionApiNormalizer, toLegacy } from '../providers/evolution-api/normalizer';
import { verifyEvolutionWebhook, extractHeaderSecret, verifySharedSecret } from '../security/auth';
import { RateLimiter, clientIp } from '../security/rate-limit';
import { evolutionWebhookSchema, chatwootWebhookSchema, deskOutboundSchema } from '../validation/schemas';
import { buildDedupeKey, ensureCorrelationId } from '../domain/identifiers';
import { claimInbound } from '../services/idempotency.service';
import { inboxForInstance } from '../services/instance-map.service';
import { isOutboundEligible, type ChatwootWebhookMessage } from '../services/chatwoot.service';
import { getAllowedAccountIds } from '../config';
import { metrics } from '../infrastructure/metrics';
import { withSpan } from '../infrastructure/tracing';
import { logger } from '../services/logger.service';
import { maskJid } from '../security/redaction';

const webhookLimiter = new RateLimiter({
  max: config.rateLimitWebhookMax,
  windowMs: config.rateLimitWebhookWindowMs,
});

function headersOf(req: { headers: unknown }): Record<string, string | string[] | undefined> {
  const h = (req.headers ?? {}) as Record<string, unknown>;
  const out: Record<string, string | string[] | undefined> = {};
  for (const [k, v] of Object.entries(h)) {
    if (typeof v === 'string' || Array.isArray(v)) out[k.toLowerCase()] = v as string | string[];
  }
  return out;
}

const IGNORABLE_EVOLUTION_EVENTS = /^(connection\.update|qrcode|instance|status\.instance|presence|chat\.presence)/i;

export async function webhookRoutes(fastify: FastifyInstance): Promise<void> {
  const evolutionHandler = async (
    req: {
      id: string;
      body: unknown;
      query: unknown;
      headers: unknown;
      ip: string;
      socket?: { remoteAddress?: string };
    },
    reply: { status: (c: number) => { send: (b: unknown) => unknown }; send: (b: unknown) => unknown },
  ) => {
    const correlationId = ensureCorrelationId((req as { id?: unknown }).id ?? uuidv4());
    const ip = clientIp((req.headers as Record<string, unknown>)?.['x-forwarded-for'], req.ip, config.trustProxy);
    if (!webhookLimiter.allow(`evo:${ip}`)) {
      metrics.webhooksRejected.inc({ route: 'evolution', code: 'RATE_LIMITED' });
      return reply
        .status(429)
        .send({ error: { code: 'RATE_LIMITED', message: 'slow down', correlation_id: correlationId } });
    }
    metrics.webhooksReceived.inc({ provider: 'evolution-api', route: 'evolution' });

    const headers = headersOf(req);
    const queryKey = ((req.query ?? {}) as Record<string, unknown>)['apikey'];
    const auth = verifyEvolutionWebhook({
      headers,
      queryKey,
      expected: config.webhookSecretEvolution,
      allowLegacyQuery: config.allowLegacyQuerySecret,
    });
    if (!auth.ok) {
      metrics.webhooksRejected.inc({ route: 'evolution', code: 'AUTH_ERROR' });
      await AuditService.createEvent({
        provider: 'evolution-api',
        event_type: 'AUTH_FAIL',
        correlation_id: correlationId,
        status: 'ignored',
        last_error: { reason: auth.reason ?? 'unauthorized', source: auth.source },
      });
      logger.warn({ correlationId, route: 'evolution', reason: auth.reason }, 'webhook auth failed');
      return reply
        .status(403)
        .send({ error: { code: 'AUTH_ERROR', message: 'Unauthorized', correlation_id: correlationId } });
    }

    // 2. Validate envelope
    const parsed = evolutionWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      metrics.webhooksRejected.inc({ route: 'evolution', code: 'VALIDATION_ERROR' });
      await AuditService.createEvent({
        provider: 'evolution-api',
        event_type: 'INVALID_PAYLOAD',
        correlation_id: correlationId,
        status: 'ignored',
        last_error: { issues: parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path, message: i.message })) },
      });
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook payload', correlation_id: correlationId },
      });
    }

    const rawBody = parsed.data as Record<string, unknown>;
    const eventName = String(rawBody['event'] ?? rawBody['type'] ?? '');

    // 3a. Ignorable transport signals (presence, connection, qrcode…): audit + ack, no DLQ.
    if (IGNORABLE_EVOLUTION_EVENTS.test(eventName)) {
      metrics.unknownEvents.inc({ provider: 'evolution-api', type: 'ignored-known' });
      await AuditService.createEvent({
        provider: 'evolution-api',
        event_type: 'IGNORED_SIGNAL',
        correlation_id: correlationId,
        status: 'ignored',
        last_error: { event: eventName.slice(0, 64) },
      });
      return reply.send({ status: 'ignored_signal', correlation_id: correlationId });
    }

    // 3b. Normalize → canonical
    const canonical = await withSpan('webhook.validate', correlationId, async () =>
      EvolutionApiNormalizer.normalize(rawBody),
    );
    if (!canonical) {
      metrics.unknownEvents.inc({ provider: 'evolution-api', type: 'unparseable' });
      await AuditService.createEvent({
        provider: 'evolution-api',
        event_type: 'INVALID_PAYLOAD',
        correlation_id: correlationId,
        status: 'ignored',
        last_error: { event: eventName.slice(0, 64) },
      });
      return reply.send({ status: 'ignored_invalid', correlation_id: correlationId });
    }

    // 3c. Provider echo of our own sends must not loop back into inbound.
    if (canonical.fromMe && canonical.type !== 'receipt') {
      await AuditService.createEvent({
        provider: 'evolution-api',
        event_type: 'ECHO_SELF',
        instance: canonical.providerInstanceId,
        message_id: canonical.providerMessageId,
        remote_jid: canonical.remoteJid,
        correlation_id: correlationId,
        status: 'ignored',
      });
      return reply.send({ status: 'ignored_echo', correlation_id: correlationId });
    }

    // 4. Instance allowlist
    const inboxId = inboxForInstance(canonical.providerInstanceId);
    if (!inboxId) {
      metrics.webhooksRejected.inc({ route: 'evolution', code: 'NOT_FOUND' });
      await AuditService.createEvent({
        provider: 'evolution-api',
        event_type: 'UNKNOWN_INSTANCE',
        instance: canonical.providerInstanceId,
        message_id: canonical.providerMessageId,
        remote_jid: canonical.remoteJid,
        correlation_id: correlationId,
        status: 'ignored',
      });
      logger.warn({ correlationId, instance: canonical.providerInstanceId }, 'webhook from unknown instance');
      return reply.send({ status: 'ignored_unknown_instance', correlation_id: correlationId });
    }

    // 5. Persist raw FIRST (durable before async ack)
    const dedupeKey = buildDedupeKey({
      provider: canonical.provider,
      instance: canonical.providerInstanceId,
      id: canonical.providerMessageId,
      kind: canonical.type,
      direction: 'inbound',
    });
    const rawEventId = await withSpan('event.persist', correlationId, async () =>
      AuditService.createEvent({
        provider: 'evolution-api',
        event_type: canonical.type === 'receipt' ? 'WA_RECEIPT' : 'WA_INBOUND',
        instance: canonical.providerInstanceId,
        message_id: canonical.providerMessageId,
        remote_jid: canonical.remoteJid,
        payload_raw: rawBody,
        correlation_id: correlationId,
        status: 'received',
        direction: 'inbound',
        dedupe_key: dedupeKey,
        provider_instance_id: canonical.providerInstanceId,
        provider_message_id: canonical.providerMessageId,
      }),
    );

    // 6. Dedupe: redis fast-path + postgres durable claim
    const [fastOk, durableFirst] = await withSpan('dedupe.check', correlationId, async () =>
      Promise.all([
        DedupeService.acquireLock(`dedupe:${dedupeKey}`, config.dedupeTtlSeconds),
        claimInbound({
          provider: canonical.provider,
          instance: canonical.providerInstanceId,
          messageId: canonical.providerMessageId,
        }),
      ]),
    );
    if (!fastOk || !durableFirst) {
      metrics.eventsDuplicate.inc({ provider: 'evolution-api', direction: 'inbound' });
      logger.info({ correlationId, jid: maskJid(canonical.remoteJid) }, 'duplicate inbound ignored');
      return reply.send({ status: 'duplicate', correlation_id: correlationId });
    }

    // 7. Enqueue by canonical type
    await withSpan('queue.enqueue', correlationId, async () => {
      if (canonical.type === 'receipt') {
        await QueueService.enqueueReceipt({ rawEventId, canonical: { ...canonical }, correlationId });
      } else if (['image', 'video', 'audio', 'voice', 'document'].includes(canonical.type) && config.featureMedia) {
        await QueueService.enqueueInbound({
          rawEventId,
          normalized: toLegacy(canonical),
          canonical,
          correlationId,
        });
      } else if (['reaction', 'location', 'contact'].includes(canonical.type)) {
        await QueueService.enqueueInbound({ rawEventId, normalized: toLegacy(canonical), canonical, correlationId });
      } else if (canonical.type === 'text') {
        await QueueService.enqueueInbound({ rawEventId, normalized: toLegacy(canonical), canonical, correlationId });
      } else {
        metrics.unknownEvents.inc({ provider: 'evolution-api', type: 'unsupported' });
        await AuditService.updateStatus(rawEventId, 'ignored', { reason: `unsupported:${canonical.type}` });
      }
    });
    metrics.jobsEnqueued.inc({ queue: 'inbound' });
    await AuditService.updateStatus(rawEventId, 'enqueued');
    logger.info(
      {
        correlationId,
        instance: canonical.providerInstanceId,
        jid: maskJid(canonical.remoteJid),
        type: canonical.type,
      },
      'inbound accepted',
    );
    return reply.send({ status: 'queued', correlation_id: correlationId });
  };

  fastify.all('/evolution/*', evolutionHandler as never);
  fastify.all('/evolution', evolutionHandler as never);

  fastify.post('/desk', (async (
    req: { id: string; body: unknown; headers: unknown; ip: string },
    reply: { status: (c: number) => { send: (b: unknown) => unknown }; send: (b: unknown) => unknown },
  ) => {
    const correlationId = ensureCorrelationId((req as { id?: unknown }).id ?? uuidv4());
    const ip = clientIp((req.headers as Record<string, unknown>)?.['x-forwarded-for'], req.ip, config.trustProxy);
    if (!webhookLimiter.allow(`desk:${ip}`)) {
      metrics.webhooksRejected.inc({ route: 'desk', code: 'RATE_LIMITED' });
      return reply.status(429).send({
        error: { code: 'RATE_LIMITED', message: 'slow down', correlation_id: correlationId },
      });
    }

    const { secret } = extractHeaderSecret(headersOf(req));
    if (!secret || !verifySharedSecret(secret, config.deskWebhookSecret)) {
      metrics.webhooksRejected.inc({ route: 'desk', code: 'AUTH_ERROR' });
      return reply.status(403).send({
        error: { code: 'AUTH_ERROR', message: 'Unauthorized', correlation_id: correlationId },
      });
    }

    const parsed = deskOutboundSchema.safeParse(req.body);
    if (!parsed.success) {
      metrics.webhooksRejected.inc({ route: 'desk', code: 'VALIDATION_ERROR' });
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook payload', correlation_id: correlationId },
      });
    }
    const command = parsed.data;
    if (!inboxForInstance(command.payload.instance)) {
      metrics.webhooksRejected.inc({ route: 'desk', code: 'NOT_FOUND' });
      return reply.status(404).send({
        error: { code: 'NOT_FOUND', message: 'Unknown instance', correlation_id: correlationId },
      });
    }

    const dedupeKey = buildDedupeKey({
      provider: 'connect-desk',
      instance: command.payload.instance,
      id: command.event_id,
      kind: 'DESK_OUTBOUND',
      direction: 'outbound',
    });
    const rawEventId = await AuditService.createEvent({
      provider: 'connect-desk',
      event_type: 'DESK_OUTBOUND',
      instance: command.payload.instance,
      message_id: command.payload.messageId,
      remote_jid: command.payload.remoteJid,
      payload_raw: { ...command, payload: { ...command.payload, content: '[redacted-at-ingress]' } },
      correlation_id: command.correlation_id ?? correlationId,
      status: 'received',
      direction: 'outbound',
      dedupe_key: dedupeKey,
    });
    const { tryClaimKey } = await import('../services/idempotency.service');
    const durableFirst = await tryClaimKey(`webhook:${dedupeKey}`, 'desk-outbound', config.dedupeTtlSeconds);
    if (!durableFirst) {
      metrics.eventsDuplicate.inc({ provider: 'connect-desk', direction: 'outbound' });
      return reply.send({ status: 'duplicate', operation_id: command.event_id, correlation_id: correlationId });
    }

    await QueueService.enqueueOutbound({
      source: 'desk',
      rawEventId,
      conversationId: command.payload.conversationId,
      messageId: command.payload.messageId,
      content: command.payload.content,
      attachments: command.payload.attachments?.map((a) => ({ file_type: a.file_type, data_url: a.url })),
      instance: command.payload.instance,
      remoteJid: command.payload.remoteJid,
      correlationId: command.correlation_id ?? correlationId,
    });
    metrics.webhooksReceived.inc({ provider: 'connect-desk', route: 'desk' });
    metrics.jobsEnqueued.inc({ queue: 'outbound' });
    await AuditService.updateStatus(rawEventId, 'enqueued');
    return reply.send({ status: 'queued', operation_id: command.event_id, correlation_id: correlationId });
  }) as never);

  if (config.chatwootEnabled) fastify.post('/chatwoot', (async (
    req: {
      id: string;
      body: unknown;
      query: unknown;
      headers: unknown;
      ip: string;
    },
    reply: { status: (c: number) => { send: (b: unknown) => unknown }; send: (b: unknown) => unknown },
  ) => {
    const correlationId = ensureCorrelationId((req as { id?: unknown }).id ?? uuidv4());
    const ip = clientIp((req.headers as Record<string, unknown>)?.['x-forwarded-for'], req.ip, config.trustProxy);
    if (!webhookLimiter.allow(`cw:${ip}`)) {
      metrics.webhooksRejected.inc({ route: 'chatwoot', code: 'RATE_LIMITED' });
      return reply
        .status(429)
        .send({ error: { code: 'RATE_LIMITED', message: 'slow down', correlation_id: correlationId } });
    }
    metrics.webhooksReceived.inc({ provider: 'chatwoot', route: 'chatwoot' });

    // Auth: header-first, legacy ?token= only when explicitly enabled.
    const headers = headersOf(req);
    const { secret: headerSecret } = extractHeaderSecret(headers);
    const queryToken = ((req.query ?? {}) as Record<string, unknown>)['token'];
    let authed = headerSecret !== undefined && verifySharedSecret(headerSecret, config.webhookSecretChatwoot);
    let authSource = 'header';
    if (!authed && config.allowLegacyQuerySecret && typeof queryToken === 'string') {
      authed = verifySharedSecret(queryToken, config.webhookSecretChatwoot);
      authSource = 'legacy-query';
    }
    if (!authed) {
      metrics.webhooksRejected.inc({ route: 'chatwoot', code: 'AUTH_ERROR' });
      await AuditService.createEvent({
        provider: 'chatwoot',
        event_type: 'AUTH_FAIL',
        correlation_id: correlationId,
        status: 'ignored',
        last_error: { source: authSource },
      });
      return reply
        .status(403)
        .send({ error: { code: 'AUTH_ERROR', message: 'Unauthorized', correlation_id: correlationId } });
    }

    const parsed = chatwootWebhookSchema.safeParse(req.body);
    if (!parsed.success) {
      metrics.webhooksRejected.inc({ route: 'chatwoot', code: 'VALIDATION_ERROR' });
      return reply.status(400).send({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid webhook payload', correlation_id: correlationId },
      });
    }
    const body = parsed.data as unknown as ChatwootWebhookMessage;

    // Loop prevention + eligibility (gateway-origin, agent/bot, private notes…)
    const eligibility = isOutboundEligible(body);
    if (!eligibility.eligible) {
      metrics.unknownEvents.inc({ provider: 'chatwoot', type: 'ignored-known' });
      return reply.send({ status: 'ignored', reason: eligibility.reason, correlation_id: correlationId });
    }

    // Account/inbox allowlist — never trust webhook-supplied IDs alone.
    const accountId = Number(body.account?.id ?? 0);
    if (!getAllowedAccountIds().includes(accountId)) {
      metrics.webhooksRejected.inc({ route: 'chatwoot', code: 'FORBIDDEN' });
      await AuditService.createEvent({
        provider: 'chatwoot',
        event_type: 'FORBIDDEN_ACCOUNT',
        correlation_id: correlationId,
        status: 'ignored',
        last_error: { accountId },
      });
      return reply
        .status(403)
        .send({ error: { code: 'FORBIDDEN', message: 'Unknown account', correlation_id: correlationId } });
    }
    const conversationId = Number(body.conversation?.id);
    const messageId = body.id ?? 0;
    const inboxId = Number(body.inbox?.id ?? body.conversation?.inbox_id ?? 0);

    const dedupeKey = buildDedupeKey({
      provider: 'chatwoot',
      instance: String(inboxId),
      id: String(messageId),
      kind: 'message_created',
      direction: 'outbound',
    });
    const rawEventId = await AuditService.createEvent({
      provider: 'chatwoot',
      event_type: 'CW_OUTBOUND',
      message_id: String(messageId),
      payload_raw: { ...body, content: '[redacted-at-ingress]' },
      correlation_id: correlationId,
      status: 'received',
      direction: 'outbound',
      dedupe_key: dedupeKey,
    });
    const isDupe = !(await DedupeService.acquireLock(`dedupe:${dedupeKey}`));
    if (isDupe) {
      metrics.eventsDuplicate.inc({ provider: 'chatwoot', direction: 'outbound' });
      return reply.send({ status: 'duplicate', correlation_id: correlationId });
    }
    // Durable webhook claim (§8): Redis is fast-path only. A DB failure throws
    // → 500 → Chatwoot retries; we never enqueue twice for the same message.
    const { tryClaimKey } = await import('../services/idempotency.service');
    const durableFirst = await tryClaimKey(`webhook:${dedupeKey}`, 'chatwoot-ingress', config.dedupeTtlSeconds);
    if (!durableFirst) {
      metrics.eventsDuplicate.inc({ provider: 'chatwoot', direction: 'outbound' });
      return reply.send({ status: 'duplicate', correlation_id: correlationId });
    }

    await QueueService.enqueueOutbound({
      rawEventId,
      conversationId,
      messageId,
      content: body.content ?? '',
      attachments: body.attachments ?? [],
      inboxId,
      accountId,
      correlationId,
    });
    metrics.jobsEnqueued.inc({ queue: 'outbound' });
    await AuditService.updateStatus(rawEventId, 'enqueued');
    return reply.send({ status: 'queued', correlation_id: correlationId });
  }) as never);
}
