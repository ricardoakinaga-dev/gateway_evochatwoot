import { Job } from 'bullmq';
import { query } from '../services/pg';
import { EvolutionService } from '../services/evolution.service';
import { ChatwootService } from '../services/chatwoot.service';
import { logEvent } from '../services/logger.service';
import crypto from 'crypto';

const evolution = new EvolutionService();
const chatwoot = new ChatwootService();

export const mediaProcessor = async (job: Job) => {
    const { instance, messageId, conversationId, remoteJid, mediaType, correlationId } = job.data;
    const logCtx = { instance, messageId, correlationId, stage: 'worker_media_start' };

    try {
        logEvent('worker_media_detected', `Processing media type: ${mediaType}`, logCtx);

        // 1. Download Media (Buffer)
        const buffer = await evolution.downloadMedia(instance, messageId);

        if (!buffer) {
            throw new Error('Failed to download media from Evolution');
        }

        const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

        // 2. Determine Correct Extension & MimeType
        let filename = `${messageId}.dat`;
        let mimetype = 'application/octet-stream';

        if (mediaType === 'image') {
            filename = `${messageId}.jpg`;
            mimetype = 'image/jpeg';
        } else if (mediaType === 'audio' || mediaType === 'voice') {
            // WhatsApp usa OGG Codec Opus geralmente
            filename = `${messageId}.ogg`;
            mimetype = 'audio/ogg';
        } else if (mediaType === 'video') {
            filename = `${messageId}.mp4`;
            mimetype = 'video/mp4';
        } else if (mediaType === 'document') {
            // Tenta detectar pdf pelo header do buffer (assinatura do PDF)
            if (buffer.toString('utf8', 0, 4) === '%PDF') {
                filename = `${messageId}.pdf`;
                mimetype = 'application/pdf';
            }
        }

        console.log(`[Media] Uploading ${filename} (${mimetype}) to Chatwoot...`);

        // 3. Attach to Chatwoot (Direct Buffer Upload)
        const attachmentId = await chatwoot.uploadAttachment(conversationId, buffer, filename);

        // 4. Persist Asset Record
        await query(`
            INSERT INTO media_assets (instance, message_id, conversation_id, remote_jid, mimetype, filename, size_bytes, sha256, storage_path_or_url, chatwoot_attachment_id, status)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'attached')
            ON CONFLICT (instance, message_id, sha256) DO NOTHING
        `, [instance, messageId, conversationId, remoteJid, mimetype, filename, buffer.length, sha256, 'chatwoot_direct', attachmentId]);

        logEvent('worker_media_attach_ok', 'Media attached successfully', logCtx);
        return { status: 'attached', attachmentId };

    } catch (e: any) {
        console.error('[Media] Error:', e);
        logEvent('worker_media_attach_fail', 'Media processing failed', logCtx, e);
        throw e;
    }
};