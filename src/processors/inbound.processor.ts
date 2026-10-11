/**
 * Inbound processor: canonical Evolution event -> Connect Desk.
 *
 * Delivery is at-least-once across the network and effectively-once at the
 * business boundary: Gateway serializes each provider message and Connect Desk
 * deduplicates by externalMessageId. A retry uses a new anti-replay delivery ID
 * while retaining the same provider message ID.
 */
import type { Job } from 'bullmq';
import { AuditService } from '../services/audit.service';
import { withAdvisoryLock } from '../services/pg';
import { QueueService } from '../services/queue.service';
import { findInboundProcessed, markInboundProcessed } from '../services/idempotency.service';
import type { CanonicalMessage, CanonicalMessageType } from '../domain/canonical';
import { metrics } from '../infrastructure/metrics';
import { withSpan } from '../infrastructure/tracing';
import { faultPoint } from '../infrastructure/faults';
import { logger } from '../services/logger.service';
import { safeErrorSummary } from '../security/redaction';
import { DeskService } from '../services/desk.service';

const desk = new DeskService();

interface InboundJobData {
  rawEventId: string;
  normalized: {
    instance: string;
    messageId: string;
    remoteJid: string;
    text: string;
    type: string;
    pushName: string;
    fromMe?: boolean;
    timestamp?: number;
  };
  canonical?: CanonicalMessage;
  correlationId: string;
  isReplay?: boolean;
}

function canonicalFromLegacy(data: InboundJobData['normalized']): CanonicalMessage {
  return {
    eventId: data.messageId,
    provider: 'evolution-api',
    providerInstanceId: data.instance,
    providerMessageId: data.messageId,
    direction: data.fromMe ? 'outbound' : 'inbound',
    remoteJid: data.remoteJid,
    pushName: data.pushName,
    fromMe: data.fromMe === true,
    type: data.type as CanonicalMessageType,
    text: data.text,
    timestamp: data.timestamp ? new Date(data.timestamp).toISOString() : new Date().toISOString(),
  };
}

export const inboundProcessor = async (job: Job<InboundJobData>) => {
  const started = Date.now();
  const { rawEventId, normalized, correlationId } = job.data;
  const canonical = job.data.canonical ?? canonicalFromLegacy(normalized);
  const provider = canonical.provider;
  const instance = canonical.providerInstanceId;
  const messageId = canonical.providerMessageId;

  return withSpan(
    'processor.execute',
    correlationId,
    async () => {
      try {
        if (canonical.type === 'receipt') {
          await QueueService.enqueueReceipt({ rawEventId, canonical, correlationId });
          await AuditService.updateStatus(rawEventId, 'enqueued');
          return { outcome: 'delegated_receipt' };
        }
        if (canonical.type === 'unknown' || canonical.type === 'unsupported') {
          metrics.unknownEvents.inc({ provider, type: 'unsupported' });
          await AuditService.updateStatus(rawEventId, 'ignored', { reason: `unsupported:${canonical.type}` });
          return { outcome: 'ignored', reason: `unsupported:${canonical.type}` };
        }

        const already = await findInboundProcessed({ provider, instance, messageId });
        if (already?.delivered_at) {
          await AuditService.updateStatus(rawEventId, 'processed', { reconciled: true, downstream: 'connect-desk' });
          metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'reconciled' });
          return {
            outcome: 'reconciled',
            deskMessageId: already.downstream_message_id,
            deskConversationId: already.downstream_conversation_id,
          };
        }

        return await withAdvisoryLock(`inbound:${provider}:${instance}:${messageId}`, async () => {
          const recheck = await findInboundProcessed({ provider, instance, messageId });
          if (recheck?.delivered_at) {
            await AuditService.updateStatus(rawEventId, 'processed', { reconciled: true, downstream: 'connect-desk' });
            metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'reconciled' });
            return {
              outcome: 'reconciled',
              deskMessageId: recheck.downstream_message_id,
              deskConversationId: recheck.downstream_conversation_id,
            };
          }

          const delivered = await desk.deliverInbound(canonical, correlationId, job.attemptsMade ?? 0);
          await faultPoint('inbound:after-desk-delivery');
          await markInboundProcessed({
            provider,
            instance,
            messageId,
            downstreamMessageId: delivered.messageId,
            downstreamConversationId: delivered.conversationId,
          });
          await AuditService.updateStatus(rawEventId, 'processed', { downstream: 'connect-desk' });
          metrics.jobsProcessed.inc({ queue: 'inbound', outcome: 'success' });
          metrics.processingLatency.observe({ queue: 'inbound' }, (Date.now() - started) / 1000);
          return {
            outcome: 'success',
            deskMessageId: delivered.messageId,
            deskConversationId: delivered.conversationId,
          };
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
