/**
 * Outbound processor: Chatwoot user message → provider send.
 *
 * Fail-closed flow (§4, §7, §9):
 *   resolve mapping → create intent → read intent → claim (pending/failed only)
 *   → pre-send work → mark sending → provider send → mark provider_accepted
 *   → mappings → complete sent.
 * - Any DB failure throws: NO provider call without proven ownership.
 * - Provider-call errors are classified (domain/intent.classifySendError):
 *   not-sent (pre-delivery proof / provider rejection) → failed + throw (retry resends safely);
 *   maybe-sent → uncertain + metric, NO throw, NO resend (operator reconciles).
 * - Intents in sending/provider_accepted/uncertain/sent are never auto-claimed;
 *   a redelivered job finalizes provider_accepted or reports uncertain.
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
  markOutboundSending,
  markProviderAccepted,
  completeOutboundIntent,
  failOutboundIntent,
  markOutboundUncertain,
  outboundIdempotencyKey,
} from '../services/idempotency.service';
import { classifySendError } from '../domain/intent';
import { normalizePhone } from '../domain/identifiers';
import { metrics } from '../infrastructure/metrics';
import { withSpan } from '../infrastructure/tracing';
import { faultPoint } from '../infrastructure/faults';
import { logger } from '../services/logger.service';
import { safeErrorSummary, maskJid } from '../security/redaction';

const chatwoot = new ChatwootService();

interface OutboundJobData {
  source?: 'desk' | 'chatwoot';
  instance?: string;
  remoteJid?: string;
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

function reportUncertain(
  correlationId: string,
  key: string,
  reason: string,
  extra?: Record<string, unknown>,
): { outcome: 'uncertain'; idempotencyKey: string; reason: string } {
  metrics.outboundUncertain.inc({ queue: 'outbound' });
  logger.error(
    { correlationId, idempotencyKey: key, reason, ...extra },
    'outbound delivery UNCERTAIN (no auto-resend)',
  );
  return { outcome: 'uncertain', idempotencyKey: key, reason };
}

export const outboundProcessor = async (job: Job<OutboundJobData>) => {
  const started = Date.now();
  const rawData = job.data;
  const correlationId = rawData.correlationId ?? randomUUID();
  const workerTag = `worker:${String(job.id ?? 'unknown')}`;

  return withSpan(
    'processor.execute',
    correlationId,
    async () => {
      const conversationId = String(rawData.conversation?.id ?? rawData.conversationId ?? '');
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
      let key: string | null = null;
      // Tracks whether the provider send was ATTEMPTED in this attempt, so the
      // outer catch can choose failed (pre-send) vs uncertain (post-send-start).
      let sendAttempted = false;

      try {
        if (rawData.source === 'desk' && rawData.instance && rawData.remoteJid) {
          instance = rawData.instance;
          remoteJid = rawData.remoteJid;
        } else {
          const numericConversationId = Number(conversationId);
          if (!numericConversationId) throw new Error('ERR_INVALID_CHATWOOT_CONVERSATION_ID');
          const res = await query(
            `SELECT instance, remote_jid FROM conversation_mappings WHERE conversation_id=$1 LIMIT 1`,
            [numericConversationId],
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
              const convData = (await chatwoot.getConversation(numericConversationId)) as {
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
              [numericConversationId, inboxId, instance, remoteJid],
            );
          }
        }
        if (!instance || !remoteJid) throw new Error('ERR_INCOMPLETE_RECIPIENT');

        // Persistent outbound intent FIRST — throws on DB failure → no send (§7).
        key = outboundIdempotencyKey({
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
        });

        const intent = await getOutboundIntent(key);
        if (!intent) throw new Error('ERR_INTENT_MISSING: intent vanished after create');

        // Terminal/ambiguous states: never auto-claim, never resend here.
        if (intent.status === 'sent') {
          if (rawData.rawEventId)
            await AuditService.updateStatus(rawData.rawEventId, 'processed', { deduped_intent: true });
          metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'duplicate_intent' });
          return { outcome: 'duplicate_intent', wamid: intent.provider_message_id };
        }
        if (intent.status === 'uncertain') {
          if (rawData.rawEventId) await AuditService.updateStatus(rawData.rawEventId, 'processed', { uncertain: true });
          metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'uncertain_seen' });
          return reportUncertain(correlationId, key, 'intent already uncertain (operator-owned)', {
            instance,
            jid: maskJid(remoteJid),
          });
        }
        if (intent.status === 'sending') {
          // Previous attempt died inside the send window (§9): do NOT resend.
          await markOutboundUncertain(key, 'redelivered while sending: prior attempt may have delivered');
          if (rawData.rawEventId) await AuditService.updateStatus(rawData.rawEventId, 'processed', { uncertain: true });
          metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'uncertain_seen' });
          return reportUncertain(correlationId, key, 'redelivered while sending', {
            instance,
            jid: maskJid(remoteJid),
          });
        }
        if (intent.status === 'provider_accepted') {
          // Provider accepted but finalization missing: finalize WITHOUT resending.
          await finalizeAccepted(key, intent.provider_message_id, {
            rawEventId: rawData.rawEventId,
            conversationId,
            chatwootMessageId,
            instance,
            started,
            source: rawData.source,
          });
          return { outcome: 'finalized_accepted', wamid: intent.provider_message_id };
        }

        // Claimable states only: pending | failed | (claimed → owned elsewhere).
        const claimed = await claimOutboundIntent(key, workerTag);
        if (!claimed) {
          metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'claimed_elsewhere' });
          return { outcome: 'claimed_elsewhere' };
        }
        await faultPoint('outbound:after-claim');

        // Pre-send work (media fetch). Errors here predate any send → failed + throw.
        const attachments = rawData.attachments ?? [];
        let media: { buffer: Buffer; filename: string; mimeType: string } | undefined;
        if (attachments.length > 0) {
          const { downloadChatwootAttachment } = await import('../application/outbound-media');
          media = await downloadChatwootAttachment(attachments[0] as Record<string, unknown>, correlationId);
        }

        await faultPoint('outbound:before-send');
        // claimed → sending BEFORE the provider call (§9). If this persist throws,
        // the outer catch marks failed (send provably not attempted).
        const marked = await markOutboundSending(key);
        if (!marked) throw new Error('ERR_INTENT_STATE: lost claim before sending');

        const provider = getProviderRouter().current();
        logger.info({ correlationId, jid: maskJid(remoteJid), instance }, 'outbound sending');
        sendAttempted = true;
        let wamid: string | undefined;
        try {
          if (media) {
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
        } catch (sendErr: unknown) {
          // Provider call failed: classify delivery knowledge (§9/§10).
          if (classifySendError(sendErr) === 'not-sent') {
            await failOutboundIntent(key, safeErrorSummary(sendErr));
            throw sendErr; // retry may reclaim from failed and resend: provider rejected, so safe.
          }
          await markOutboundUncertain(
            key,
            `provider send ambiguous: ${(sendErr as Error)?.message ?? 'unknown'}`.slice(0, 500),
          );
          if (rawData.rawEventId) await AuditService.updateStatus(rawData.rawEventId, 'processed', { uncertain: true });
          metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'uncertain' });
          return reportUncertain(correlationId, key, 'ambiguous provider send outcome', {
            instance,
            jid: maskJid(remoteJid),
          });
        }
        await faultPoint('outbound:after-send');

        // sending → provider_accepted IMMEDIATELY (§9). Throw → outer catch sees
        // sendAttempted → uncertain (never failed: delivery may have happened).
        await markProviderAccepted(key, wamid);
        await faultPoint('outbound:before-complete');
        await finalizeAccepted(key, wamid, {
          rawEventId: rawData.rawEventId,
          conversationId,
          chatwootMessageId,
          instance,
          started,
          source: rawData.source,
        });
        return { outcome: 'success', wamid };
      } catch (error: unknown) {
        metrics.jobsFailed.inc({ queue: 'outbound' });
        const summary = safeErrorSummary(error);
        logger.error({ correlationId, err: summary }, 'outbound processor failed');
        if (key && sendAttempted) {
          // Post-send-start failure outside the send try/catch (accept/finalize
          // persist failed): delivery ambiguous → uncertain, no throw, no resend.
          try {
            await markOutboundUncertain(
              key,
              `finalization failed after send: ${(error as Error)?.message ?? ''}`.slice(0, 500),
            );
          } catch {
            /* uncertain-mark best effort; job still ends without resend */
          }
          if (rawData.rawEventId)
            await AuditService.updateStatus(rawData.rawEventId, 'processed', { uncertain: true }).catch(
              () => undefined,
            );
          metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'uncertain' });
          return reportUncertain(correlationId, key, 'finalization failed after send', { instance });
        }
        // Pre-send failure: failed + throw → retry may reclaim and (re)send safely.
        if (rawData.rawEventId) await AuditService.failEvent(rawData.rawEventId, summary).catch(() => undefined);
        try {
          if (key) await failOutboundIntent(key, summary);
        } catch {
          /* intent-fail best effort; original error still thrown */
        }
        throw error;
      }
    },
    logger.debug.bind(logger),
  );
};

/** Finalize a provider_accepted intent WITHOUT resending: mappings + sent. */
async function finalizeAccepted(
  key: string,
  wamid: string | null | undefined,
  ctx: {
    rawEventId?: string;
    conversationId: string;
    chatwootMessageId: number | string;
    instance: string;
    started: number;
    source?: 'desk' | 'chatwoot';
  },
): Promise<void> {
  if (wamid && ctx.source !== 'desk') {
    await query(
      `INSERT INTO message_mappings (message_id, chatwoot_message_id, conversation_id, instance, direction, provider, provider_instance_id)
       VALUES ($1,$2,$3,$4,'outbound','evolution-api',$4) ON CONFLICT (message_id) DO NOTHING`,
      [wamid, Number(ctx.chatwootMessageId) || 0, Number(ctx.conversationId), ctx.instance],
    );
  }
  await completeOutboundIntent(key, wamid ?? undefined);
  if (ctx.rawEventId) await AuditService.updateStatus(ctx.rawEventId, 'processed', { wamid });
  metrics.jobsProcessed.inc({ queue: 'outbound', outcome: 'success' });
  metrics.processingLatency.observe({ queue: 'outbound' }, (Date.now() - ctx.started) / 1000);
}
