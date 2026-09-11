/**
 * Inbound processor: canonical Evolution event → Chatwoot contact/conversation/message.
 *
 * Duplicate safety (§6) is layered:
 *  1. Webhook-time atomic claim (claimInbound) — only one job per provider message.
 *  2. Job-level advisory lock per (provider,instance,message) — concurrent duplicate
 *     jobs serialize; the loser reconciles instead of creating (§20).
 *  3. Reconciliation: durable row (chatwoot_message_id) wins; else Chatwoot lookup
 *     by stable original_message_id on retry/replay (crash between create and
 *     mapping-save); else create.
 * DB failures throw (fail-closed): no Chatwoot side effect without proven state.
 */
import type { Job } from 'bullmq';
import { ChatwootService } from '../services/chatwoot.service';
import { AuditService } from '../services/audit.service';
import { query, withAdvisoryLock } from '../services/pg';
import { inboxForInstance } from '../services/instance-map.service';
import { QueueService } from '../services/queue.service';
import { findInboundProcessed, markInboundProcessed } from '../services/idempotency.service';
import type { CanonicalMessage } from '../domain/canonical';
import { phoneFromJid } from '../domain/identifiers';
import { metrics } from '../infrastructure/metrics';
import { withSpan } from '../infrastructure/tracing';
import { faultPoint } from '../infrastructure/faults';
import { logger } from '../services/logger.service';
import { maskJid, safeErrorSummary } from '../security/redaction';

const chatwoot = new ChatwootService();

interface InboundJobData {
  rawEventId: string;
  normalized: { instance: string; messageId: string; remoteJid: string; text: string; type: string; pushName: string };
  canonical?: CanonicalMessage;
  correlationId: string;
  isReplay?: boolean;
}

export const inboundProcessor = async (job: Job<InboundJobData>) => {
  const started = Date.now();
  const { rawEventId, normalized, correlationId } = job.data;
  const canonical = job.data.canonical;
  const provider = canonical?.provider ?? 'evolution-api';
  const instance = canonical?.providerInstanceId ?? normalized.instance;
  const messageId = canonical?.providerMessageId ?? normalized.messageId;
  const remoteJid = canonical?.remoteJid ?? normalized.remoteJid;
  const type = canonical?.type ?? normalized.type;
  const text = canonical?.text ?? normalized.text ?? '';
  const pushName = canonical?.pushName ?? normalized.pushName ?? '';
  const attempt = job.attemptsMade ?? 0;
  const needsReconcileLookup = attempt > 0 || job.data.isReplay === true;

  return withSpan(
    'processor.execute',
    correlationId,
    async () => {
      try {
        // Fast path: a previous attempt already completed (durable proof).
        const already = await findInboundProcessed({ provider, instance, messageId });
        if (already?.chatwoot_message_id) {
          await AuditService.updateStatus(rawEventId, 'processed', { reconciled: true });
          metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'reconciled' });
          return { outcome: 'reconciled', chatwootMessageId: already.chatwoot_message_id };
        }

        const inboxId = inboxForInstance(instance);
        if (!inboxId) throw new Error(`ERR_INSTANCE_NOT_FOUND: Instance ${instance} not mapped to any inbox.`);

        const phone = canonical?.phone ?? phoneFromJid(remoteJid);
        if (!phone) throw new Error(`ERR_INVALID_CONTACT: cannot derive phone from ${maskJid(remoteJid)}`);

        // Serialize concurrent duplicate jobs for the SAME provider message (§6).
        // The advisory lock is held across the check→create→mark section so the
        // loser always observes the winner's durable row (or Chatwoot evidence).
        return await withAdvisoryLock(`inbound:${provider}:${instance}:${messageId}`, async () => {
          const recheck = await findInboundProcessed({ provider, instance, messageId });
          if (recheck?.chatwoot_message_id) {
            await AuditService.updateStatus(rawEventId, 'processed', { reconciled: true });
            metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'reconciled' });
            return { outcome: 'reconciled', chatwootMessageId: recheck.chatwoot_message_id };
          }

          let contactId = await chatwoot.findContactByPhone(phone, inboxId);
          if (!contactId) contactId = await chatwoot.createContact(inboxId, (pushName || phone).slice(0, 120), phone);

          const conversationId = await findOrCreateConversationSafe(provider, instance, remoteJid, inboxId, contactId);

          // Crash-window reconciliation (§20): on retry/replay, or when a prior
          // attempt left a row without ids, look for our already-created message
          // in Chatwoot by stable original_message_id BEFORE creating.
          if ((needsReconcileLookup || recheck) && type !== 'receipt') {
            const found = await chatwoot.findMessageByOriginalId(conversationId, messageId);
            if (found) {
              await afterSideEffect({
                provider,
                instance,
                messageId,
                remoteJid,
                inboxId,
                contactId,
                conversationId,
                chatwootMessageId: found,
                rawEventId,
                started,
              });
              metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'reconciled_chatwoot' });
              return { outcome: 'reconciled_chatwoot', chatwootMessageId: found };
            }
          }

          let chatwootMessageId: number;
          try {
            if (type === 'text' || type === 'reaction' || type === 'location' || type === 'contact') {
              const label = type === 'text' ? '' : `[${type}] `;
              chatwootMessageId = await chatwoot.createIncomingMessage(
                conversationId,
                `${label}${text}`.slice(0, 10000),
                { originalMessageId: messageId },
              );
            } else if (type === 'receipt') {
              await QueueService.enqueueReceipt({ rawEventId, canonical, correlationId });
              await AuditService.updateStatus(rawEventId, 'enqueued');
              return { outcome: 'delegated_receipt' };
            } else if (['image', 'video', 'audio', 'voice', 'document'].includes(type)) {
              const caption = text ? text.slice(0, 2000) : undefined;
              chatwootMessageId = await chatwoot.createIncomingMessage(conversationId, caption ?? `…`, {
                originalMessageId: messageId,
              });
              await QueueService.enqueueMedia({
                instance,
                messageId,
                conversationId,
                remoteJid,
                mediaType: type,
                canonical,
                correlationId,
              });
            } else {
              metrics.unknownEvents.inc({ provider, type: 'unsupported' });
              await AuditService.updateStatus(rawEventId, 'ignored', { reason: `unsupported:${type}` });
              metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'ignored' });
              return { outcome: 'ignored', reason: `unsupported:${type}` };
            }
          } catch (err: unknown) {
            const status = (err as { response?: { status?: number } })?.response?.status;
            if (status === 404) {
              logger.warn({ correlationId, conversationId }, 'conversation gone (404); opening a new thread');
              const fresh = await chatwoot.findOrCreateConversation(inboxId, contactId);
              await query(
                `INSERT INTO conversation_lifecycle (provider, provider_instance_id, conversation_id, event)
                 VALUES ($1,$2,$3,'reopened')`,
                [provider, instance, fresh],
              );
              chatwootMessageId = await chatwoot.createIncomingMessage(fresh, text.slice(0, 10000), {
                originalMessageId: messageId,
              });
              return afterSideEffect({
                provider,
                instance,
                messageId,
                remoteJid,
                inboxId,
                contactId,
                conversationId: fresh,
                chatwootMessageId,
                rawEventId,
                started,
              }).then(() => ({ outcome: 'success' as const, chatwootMessageId }));
            }
            throw err;
          }

          await faultPoint('inbound:after-chatwoot-create');
          const out = await afterSideEffect({
            provider,
            instance,
            messageId,
            remoteJid,
            inboxId,
            contactId,
            conversationId,
            chatwootMessageId,
            rawEventId,
            started,
          });
          return { outcome: 'success' as const, chatwootMessageId, ...out };
        });
      } catch (error: unknown) {
        metrics.jobsFailed.inc({ queue: 'inbound' });
        logger.error({ correlationId, err: safeErrorSummary(error) }, 'inbound processor failed');
        await AuditService.failEvent(rawEventId, safeErrorSummary(error)).catch(() => undefined);
        throw error;
      }
    },
    logger.debug.bind(logger),
  );
};

/** Persist mappings + durable mark + audit AFTER the Chatwoot side effect. Throws on DB failure. */
async function afterSideEffect(opts: {
  provider: string;
  instance: string;
  messageId: string;
  remoteJid: string;
  inboxId: number;
  contactId: number;
  conversationId: number;
  chatwootMessageId: number;
  rawEventId: string;
  started: number;
}): Promise<Record<string, unknown>> {
  await faultPoint('inbound:before-mapping-save');
  await query(
    `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, contact_id, updated_at, provider)
     VALUES ($1,$2,$3,$4,$5,NOW(),$6)
     ON CONFLICT (conversation_id) DO UPDATE SET updated_at=NOW(), contact_id=EXCLUDED.contact_id,
       instance=EXCLUDED.instance, remote_jid=EXCLUDED.remote_jid, provider=EXCLUDED.provider`,
    [opts.conversationId, opts.inboxId, opts.instance, opts.remoteJid, opts.contactId, opts.provider],
  );
  await query(
    `INSERT INTO message_mappings (message_id, chatwoot_message_id, conversation_id, instance, direction, provider, provider_instance_id)
     VALUES ($1,$2,$3,$4,'inbound',$5,$6) ON CONFLICT (message_id) DO NOTHING`,
    [opts.messageId, opts.chatwootMessageId, opts.conversationId, opts.instance, opts.provider, opts.instance],
  );
  await markInboundProcessed({
    provider: opts.provider,
    instance: opts.instance,
    messageId: opts.messageId,
    chatwootMessageId: opts.chatwootMessageId,
    conversationId: opts.conversationId,
  });
  await AuditService.updateStatus(opts.rawEventId, 'processed');
  metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'success' });
  metrics.processingLatency.observe({ queue: 'inbound' }, (Date.now() - opts.started) / 1000);
  return {};
}

/**
 * Race-safe conversation resolution (§19): advisory lock per
 * (provider,instance,jid,inbox) + provider-aware UNIQUE index guarantees one
 * active mapping under concurrency.
 */
async function findOrCreateConversationSafe(
  provider: string,
  instance: string,
  remoteJid: string,
  inboxId: number,
  contactId: number,
): Promise<number> {
  return withAdvisoryLock(`conv:${provider}:${instance}:${remoteJid}:${inboxId}`, async () => {
    const existing = await query(
      `SELECT conversation_id FROM conversation_mappings
       WHERE provider=$1 AND instance=$2 AND remote_jid=$3 AND inbox_id=$4
       ORDER BY updated_at DESC LIMIT 1`,
      [provider, instance, remoteJid, inboxId],
    );
    if ((existing.rowCount ?? 0) > 0) return Number((existing.rows[0] as { conversation_id: number }).conversation_id);
    const legacy = await query(
      `SELECT conversation_id FROM conversation_mappings WHERE remote_jid=$1 AND inbox_id=$2 LIMIT 1`,
      [remoteJid, inboxId],
    );
    if ((legacy.rowCount ?? 0) > 0) return Number((legacy.rows[0] as { conversation_id: number }).conversation_id);
    const created = await chatwoot.findOrCreateConversation(inboxId, contactId);
    await query(
      `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, contact_id, updated_at, provider)
       VALUES ($1,$2,$3,$4,$5,NOW(),$6) ON CONFLICT (conversation_id) DO NOTHING`,
      [created, inboxId, instance, remoteJid, contactId, provider],
    );
    return created;
  });
}
