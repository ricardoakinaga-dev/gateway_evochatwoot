/**
 * Inbound processor: canonical Evolution event → Chatwoot contact/conversation/message.
 * - Conversation mapping is race-safe (provider-aware UNIQUE + advisory lock).
 * - Reconciliation: if a retry finds inbound_processed already filled, reuse it.
 * - Text goes inline; media types enqueue the media pipeline (no placeholders).
 */
import type { Job } from 'bullmq';
import { ChatwootService } from '../services/chatwoot.service';
import { AuditService } from '../services/audit.service';
import { query } from '../services/pg';
import { inboxForInstance } from '../services/instance-map.service';
import { QueueService } from '../services/queue.service';
import { findInboundProcessed, markInboundProcessed } from '../services/idempotency.service';
import type { CanonicalMessage } from '../domain/canonical';
import { normalizePhone } from '../domain/identifiers';
import { metrics } from '../infrastructure/metrics';
import { withSpan } from '../infrastructure/tracing';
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

  return withSpan(
    'processor.execute',
    correlationId,
    async () => {
      try {
        // Reconciliation: a previous attempt may have succeeded before crashing.
        const already = await findInboundProcessed({ provider, instance, messageId }).catch(() => null);
        if (already?.chatwoot_message_id) {
          await AuditService.updateStatus(rawEventId, 'processed', { reconciled: true });
          metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'reconciled' });
          return { outcome: 'reconciled', chatwootMessageId: already.chatwoot_message_id };
        }

        const inboxId = inboxForInstance(instance);
        if (!inboxId) throw new Error(`ERR_INSTANCE_NOT_FOUND: Instance ${instance} not mapped to any inbox.`);

        const phone = canonical?.phone ?? normalizePhone(remoteJid.split('@')[0]);
        if (!phone) throw new Error(`ERR_INVALID_CONTACT: cannot derive phone from ${maskJid(remoteJid)}`);

        let contactId = await chatwoot.findContactByPhone(phone, inboxId);
        if (!contactId) contactId = await chatwoot.createContact(inboxId, (pushName || phone).slice(0, 120), phone);

        const conversationId = await findOrCreateConversationSafe(provider, instance, remoteJid, inboxId, contactId);

        let chatwootMessageId: number;
        try {
          if (type === 'text' || type === 'reaction' || type === 'location' || type === 'contact') {
            const label = type === 'text' ? '' : `[${type}] `;
            chatwootMessageId = await chatwoot.createIncomingMessage(
              conversationId,
              `${label}${text}`.slice(0, 10000),
              {
                originalMessageId: messageId,
              },
            );
          } else if (type === 'receipt') {
            // Receipts arriving on the inbound queue (legacy path) are delegated.
            await QueueService.enqueueReceipt({ rawEventId, canonical, correlationId });
            await AuditService.updateStatus(rawEventId, 'enqueued');
            return { outcome: 'delegated_receipt' };
          } else if (['image', 'video', 'audio', 'voice', 'document'].includes(type)) {
            // Real media path: text/caption inline + media pipeline attaches the file.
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
            // unknown/unsupported: audited, acknowledged, never DLQ'd by default.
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
            ).catch(() => undefined);
            chatwootMessageId = await chatwoot.createIncomingMessage(conversationId, text.slice(0, 10000), {
              originalMessageId: messageId,
            });
          } else {
            throw err;
          }
        }

        await query(
          `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, contact_id, updated_at, provider)
         VALUES ($1,$2,$3,$4,$5,NOW(),$6)
         ON CONFLICT (conversation_id) DO UPDATE SET updated_at=NOW(), contact_id=EXCLUDED.contact_id,
           instance=EXCLUDED.instance, remote_jid=EXCLUDED.remote_jid, provider=EXCLUDED.provider`,
          [conversationId as number, inboxId, instance, remoteJid, contactId, provider],
        );
        await query(
          `INSERT INTO message_mappings (message_id, chatwoot_message_id, conversation_id, instance, direction, provider, provider_instance_id)
         VALUES ($1,$2,$3,$4,'inbound',$5,$6) ON CONFLICT (message_id) DO NOTHING`,
          [messageId, chatwootMessageId as number, conversationId as number, instance, provider, instance],
        );
        await markInboundProcessed({
          provider,
          instance,
          messageId,
          chatwootMessageId: chatwootMessageId as number,
          conversationId: conversationId as number,
        }).catch(() => undefined);
        await AuditService.updateStatus(rawEventId, 'processed');
        metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'success' });
        metrics.processingLatency.observe({ queue: 'inbound' }, (Date.now() - started) / 1000);
        return { outcome: 'success', chatwootMessageId };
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

/**
 * Race-safe conversation resolution: advisory lock per (provider,instance,jid,inbox)
 * + provider-aware UNIQUE index guarantees one active mapping under concurrency.
 */
async function findOrCreateConversationSafe(
  provider: string,
  instance: string,
  remoteJid: string,
  inboxId: number,
  contactId: number,
): Promise<number> {
  const lockKey = `conv:${provider}:${instance}:${remoteJid}:${inboxId}`;
  await query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);
  const existing = await query(
    `SELECT conversation_id FROM conversation_mappings
     WHERE provider=$1 AND instance=$2 AND remote_jid=$3 AND inbox_id=$4
     ORDER BY updated_at DESC LIMIT 1`,
    [provider, instance, remoteJid, inboxId],
  );
  if ((existing.rowCount ?? 0) > 0) return Number(existing.rows[0].conversation_id);
  // Legacy rows without provider column value still match via fallback:
  const legacy = await query(
    `SELECT conversation_id FROM conversation_mappings WHERE remote_jid=$1 AND inbox_id=$2 LIMIT 1`,
    [remoteJid, inboxId],
  );
  if ((legacy.rowCount ?? 0) > 0) return Number(legacy.rows[0].conversation_id);
  const created = await chatwoot.findOrCreateConversation(inboxId, contactId);
  await query(
    `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, contact_id, updated_at, provider)
     VALUES ($1,$2,$3,$4,$5,NOW(),$6) ON CONFLICT (conversation_id) DO NOTHING`,
    [created, inboxId, instance, remoteJid, contactId, provider],
  );
  return created;
}
