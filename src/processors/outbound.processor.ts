/**
 * Outbound processor: Chatwoot user message → provider send.
 * Flow: resolve mapping → create outbound INTENT (persistent) → claim →
 * provider send via ProviderRouter → record provider message id.
 * Retries check intent state first: an already-sent intent is never re-sent.
 */
import type { Job } from 'bullmq';
import { createHash, randomUUID } from 'crypto';
import { ChatwootService } from '../services/chatwoot.service';
import { query } from '../services/pg';
import { AuditService } from '../services/audit.service';
import { instanceForInbox } from '../services/instance-map.service';
import { getProviderRouter } from '../providers/router';
import {
  createOutboundIntent,
  getOutboundIntent,
  claimOutboundIntent,
  completeOutboundIntent,
  failOutboundIntent,
  outboundIdempotencyKey,
} from '../services/idempotency.service';
import { normalizePhone } from '../domain/identifiers';
import { metrics } from '../infrastructure/metrics';
import { withSpan } from '../infrastructure/tracing';
import { logger } from '../services/logger.service';
import { safeErrorSummary, maskJid } from '../security/redaction';

const chatwoot = new ChatwootService();

interface OutboundJobData {
  rawEventId?: string;
  conversation?: { id?: number | string; inbox_id?: number | string; meta?: { sender?: { phone_number?: string } } };
  conversationId?: number | string;
  content?: string;
  attachments?: Array<{ file_type?: string; data_url?: string; fileType?: string; dataUrl?: string }>;
  id?: number | string;
  messageId?: number | string;
  inbox?: { id?: number | string };
  inbox_id?: number | string;
  inboxId?: number | string;
  accountId?: number | string;
  message_type?: string;
  messageType?: string;
  private?: boolean;
  correlationId?: string;
  isReplay?: boolean;
}

export const outboundProcessor = async (job: Job<OutboundJobData>) => {
  const started = Date.now();
  const rawData = job.data;
  const correlationId = rawData.correlationId ?? randomUUID();

  return withSpan(
    'processor.execute',
    correlationId,
    async () => {
      const conversationId = Number(rawData.conversation?.id ?? rawData.conversationId);
      const content = (rawData.content ?? '').toString();
      const chatwootMessageId = rawData.id ?? rawData.messageId ?? 'unknown';
      const inboxId = Number(
        rawData.inbox?.id ?? rawData.conversation?.inbox_id ?? rawData.inbox_id ?? rawData.inboxId ?? 0,
      );
      const messageType = rawData.message_type ?? rawData.messageType;
      if (messageType === 'incoming' || rawData.private === true) {
        return { status: 'skipped', reason: 'incoming_or_private' };
      }
      if (!conversationId || (!content.trim() && (rawData.attachments?.length ?? 0) === 0)) {
        return { status: 'skipped', reason: 'invalid_payload' };
      }

      let instance: string | null = null;
      let remoteJid: string | null = null;
      try {
        const res = await query(
          `SELECT instance, remote_jid FROM conversation_mappings WHERE conversation_id=$1 LIMIT 1`,
          [conversationId],
        );
        if ((res.rowCount ?? 0) > 0) {
          instance = String(res.rows[0].instance);
          remoteJid = String(res.rows[0].remote_jid);
        } else {
          if (!inboxId) throw new Error('ERR_MISSING_INBOX_ID');
          instance = instanceForInbox(inboxId);
          if (!instance) throw new Error(`ERR_NO_INSTANCE: Inbox ${inboxId} not mapped.`);
          let phoneNumber =
            rawData.conversation?.meta?.sender?.phone_number ??
            (rawData as Record<string, unknown>)['sender_phone_number'];
          if (!phoneNumber || typeof phoneNumber !== 'string') {
            const convData = (await chatwoot.getConversation(conversationId)) as {
              meta?: { sender?: { phone_number?: string } };
            };
            phoneNumber = convData.meta?.sender?.phone_number;
          }
          const phone = normalizePhone(typeof phoneNumber === 'string' ? phoneNumber : null);
          if (!phone) throw new Error('ERR_PHONE_NOT_FOUND_API');
          remoteJid = `${phone.replace(/\D/g, '')}@s.whatsapp.net`;
          await query(
            `INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, updated_at)
           VALUES ($1,$2,$3,$4,NOW()) ON CONFLICT (conversation_id) DO UPDATE SET instance=EXCLUDED.instance, remote_jid=EXCLUDED.remote_jid`,
            [conversationId, inboxId, instance, remoteJid],
          );
        }
        if (!instance || !remoteJid) throw new Error('ERR_INCOMPLETE_RECIPIENT');

        // Persistent outbound intent (created before any provider send).
        const key = outboundIdempotencyKey({
          provider: 'evolution-api',
          instance,
          conversationId,
          chatwootMessageId,
        });
        const payloadHash = createHash('sha256')
          .update(`${content}|${JSON.stringify(rawData.attachments ?? [])}`)
          .digest('hex');
        await createOutboundIntent({
          idempotencyKey: key,
          provider: 'evolution-api',
          instance,
          toRemoteJid: remoteJid,
          kind: (rawData.attachments?.length ?? 0) > 0 ? 'media' : 'text',
          payloadHash,
        }).catch(() => 'exists' as const);

        const existing = await getOutboundIntent(key).catch(() => null);
        if (existing?.status === 'sent') {
          if (rawData.rawEventId)
            await AuditService.updateStatus(rawData.rawEventId, 'processed', { deduped_intent: true });
          metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'duplicate_intent' });
          return { outcome: 'duplicate_intent', wamid: existing.provider_message_id };
        }
        const claimed = await claimOutboundIntent(key, `worker:${job.id ?? 'unknown'}`).catch(() => true);
        if (!claimed) {
          return { outcome: 'claimed_elsewhere' };
        }

        const provider = getProviderRouter().current();
        logger.info({ correlationId, jid: maskJid(remoteJid), instance }, 'outbound sending');
        let wamid: string | undefined;
        const attachments = rawData.attachments ?? [];
        if (attachments.length > 0) {
          // Outbound media: fetch Chatwoot attachment via SSRF-guarded download, then provider send.
          const { downloadChatwootAttachment } = await import('../application/outbound-media');
          const media = await downloadChatwootAttachment(attachments[0] as Record<string, unknown>, correlationId);
          const base = {
            instance,
            toRemoteJid: remoteJid,
            filename: media.filename,
            mimeType: media.mimeType,
            caption: content || undefined,
            correlationId,
          };
          const kind = (media.mimeType.split('/')[0] ?? 'document') as 'image' | 'audio' | 'video' | 'document';
          if (media.mimeType === 'audio/ogg') {
            wamid = (await provider.sendVoice({ ...base, buffer: media.buffer })).providerMessageId;
          } else if (kind === 'image')
            wamid = (await provider.sendImage({ ...base, buffer: media.buffer })).providerMessageId;
          else if (kind === 'video')
            wamid = (await provider.sendVideo({ ...base, buffer: media.buffer })).providerMessageId;
          else if (kind === 'audio')
            wamid = (await provider.sendAudio({ ...base, buffer: media.buffer })).providerMessageId;
          else wamid = (await provider.sendDocument({ ...base, buffer: media.buffer })).providerMessageId;
        } else {
          wamid = (await provider.sendText({ instance, toRemoteJid: remoteJid, text: content, correlationId }))
            .providerMessageId;
        }

        await completeOutboundIntent(key, wamid).catch(() => undefined);
        if (wamid) {
          await query(
            `INSERT INTO message_mappings (message_id, chatwoot_message_id, conversation_id, instance, direction, provider, provider_instance_id)
           VALUES ($1,$2,$3,$4,'outbound','evolution-api',$4) ON CONFLICT (message_id) DO NOTHING`,
            [wamid, Number(chatwootMessageId) || 0, conversationId, instance],
          );
        }
        if (rawData.rawEventId) await AuditService.updateStatus(rawData.rawEventId, 'processed', { wamid });
        metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'success' });
        metrics.processingLatency.observe({ queue: 'outbound' }, (Date.now() - started) / 1000);
        return { outcome: 'success', wamid };
      } catch (error: unknown) {
        metrics.jobsFailed.inc({ queue: 'outbound' });
        logger.error({ correlationId, err: safeErrorSummary(error) }, 'outbound processor failed');
        if (rawData.rawEventId)
          await AuditService.failEvent(rawData.rawEventId, safeErrorSummary(error)).catch(() => undefined);
        // Intent stays claimable for retry unless terminal; mark failed for observability.
        try {
          const key = instance
            ? outboundIdempotencyKey({ provider: 'evolution-api', instance, conversationId, chatwootMessageId })
            : null;
          if (key) await failOutboundIntent(key, safeErrorSummary(error));
        } catch {
          /* best effort */
        }
        throw error;
      }
    },
    logger.debug.bind(logger),
  );
};
