/**
 * Media processor: provider download → validate (MIME/size/sniff) → store →
 * Chatwoot attach. Idempotent by (provider, instance, message) staged identity
 * + SHA-256; bounded memory via size caps (Evolution returns base64 — capped by
 * MEDIA_MAX_BYTES before decode where possible).
 */
import type { Job } from 'bullmq';
import { query } from '../services/pg';
import { ChatwootService } from '../services/chatwoot.service';
import { getProviderRouter } from '../providers/router';
import { storeBuffer } from '../infrastructure/media-store';
import { validateMediaMeta } from '../infrastructure/media-store';
import { metrics } from '../infrastructure/metrics';
import { withSpan } from '../infrastructure/tracing';
import { logger, logEvent } from '../services/logger.service';
import { safeErrorSummary } from '../security/redaction';
import { tryClaimKey } from '../services/idempotency.service';
import { faultPoint } from '../infrastructure/faults';
import type { CanonicalMessage } from '../domain/canonical';

interface MediaJobData {
  instance: string;
  messageId: string;
  conversationId: number;
  remoteJid: string;
  mediaType: string;
  canonical?: CanonicalMessage;
  correlationId: string;
}

const CAPTION_BY_TYPE: Record<string, { filename: string; mime: string }> = {
  image: { filename: 'image.jpg', mime: 'image/jpeg' },
  audio: { filename: 'audio.mp3', mime: 'audio/mpeg' },
  voice: { filename: 'voice.ogg', mime: 'audio/ogg' },
  video: { filename: 'video.mp4', mime: 'video/mp4' },
  document: { filename: 'document.pdf', mime: 'application/pdf' },
};

export const mediaProcessor = async (job: Job<MediaJobData>) => {
  const started = Date.now();
  const { instance, messageId, conversationId, remoteJid, mediaType, correlationId } = job.data;
  const canonical = job.data.canonical;

  return withSpan(
    'processor.execute',
    correlationId,
    async () => {
      // Stage 1 idempotency: same media job twice → one effective attachment.
      // Fail-closed: a DB error throws → retry later, never double-attach (§4).
      // Long TTL (30d): retries after crash still observe the first claim and
      // reconcile against media_assets instead of re-attaching.
      const stageKey = `media:evolution-api:${instance}:${messageId}`;
      const first = await tryClaimKey(stageKey, 'media', 30 * 24 * 3600);
      if (!first) {
        const existing = await query(
          `SELECT chatwoot_attachment_id FROM media_assets WHERE instance=$1 AND message_id=$2 ORDER BY created_at DESC LIMIT 1`,
          [instance, messageId],
        );
        metrics.jobsProcessed.inc({ queue: 'media', outcome: 'duplicate' });
        return { status: 'duplicate', attachmentId: existing.rows[0]?.chatwoot_attachment_id ?? null };
      }

      try {
        logEvent('worker_media_detected', `Processing media type: ${mediaType}`, {
          correlation_id: correlationId,
          instance,
          messageId,
        });
        const provider = getProviderRouter().current();
        const downloaded = await withSpan('provider.download_media', correlationId, async () =>
          provider.downloadMedia({ instance, providerMessageId: messageId, correlationId }),
        );
        if (!downloaded) throw new Error('ERR_MEDIA_DOWNLOAD: empty response from provider');

        const declared = canonical?.media;
        const check = validateMediaMeta({
          declaredMime: downloaded.mimeType ?? declared?.mimeType ?? CAPTION_BY_TYPE[mediaType]?.mime,
          filename: downloaded.filename ?? declared?.filename ?? CAPTION_BY_TYPE[mediaType]?.filename ?? messageId,
          sizeBytes: downloaded.sizeBytes,
          head: downloaded.buffer.subarray(0, 16),
        });
        if (!check.ok) throw new Error(`ERR_MEDIA_POLICY: ${check.reason}`);

        const stored = await withSpan('media.store', correlationId, async () => storeBuffer(downloaded.buffer));
        metrics.mediaBytes.inc({ direction: 'inbound' }, stored.sizeBytes);
        await faultPoint('media:after-store');

        const chatwoot = new ChatwootService();
        await faultPoint('media:before-attach');
        const attachmentId = await chatwoot.uploadAttachment(conversationId, downloaded.buffer, check.filename, {
          caption: declared?.caption,
          originalMessageId: messageId,
        });

        await query(
          `INSERT INTO media_assets (instance, message_id, conversation_id, remote_jid, mimetype, filename, size_bytes, sha256,
           storage_driver, storage_path_or_url, chatwoot_attachment_id, status, provider, direction)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'filesystem',$9,$10,'attached','evolution-api','inbound')
         ON CONFLICT DO NOTHING`,
          [
            instance,
            messageId,
            conversationId,
            remoteJid,
            check.mimeType,
            check.filename,
            stored.sizeBytes,
            stored.sha256,
            stored.storageKey,
            attachmentId,
          ],
        );
        logEvent('worker_media_attach_ok', 'Media attached successfully', {
          correlation_id: correlationId,
          instance,
          messageId,
        });
        metrics.jobsProcessed.inc({ queue: 'media', outcome: 'success' });
        metrics.mediaDuration.observe({ direction: 'inbound' }, (Date.now() - started) / 1000);
        return { status: 'attached', attachmentId };
      } catch (e: unknown) {
        metrics.jobsFailed.inc({ queue: 'media' });
        logger.error({ correlationId, instance, err: safeErrorSummary(e) }, 'media processing failed');
        logEvent(
          'worker_media_attach_fail',
          'Media processing failed',
          { correlation_id: correlationId, instance, messageId },
          e,
        );
        await query(
          `INSERT INTO media_assets (instance, message_id, conversation_id, remote_jid, status, last_error, provider, direction)
         VALUES ($1,$2,$3,$4,'failed',$5,'evolution-api','inbound')
         ON CONFLICT DO NOTHING`,
          [instance, messageId, conversationId, remoteJid, JSON.stringify(safeErrorSummary(e))],
        ).catch(() => undefined);
        throw e;
      }
    },
    logger.debug.bind(logger),
  );
};
