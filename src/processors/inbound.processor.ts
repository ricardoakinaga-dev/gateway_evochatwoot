import { Job } from 'bullmq';
import { ChatwootService } from '../services/chatwoot.service';
import { AuditService } from '../services/audit.service';
import { query } from '../services/pg';
import { getInstanceInboxMap } from '../config';

const chatwoot = new ChatwootService();

export const inboundProcessor = async (job: Job) => {
    const { rawEventId, normalized, correlationId } = job.data;
    const { instance, messageId, remoteJid, text, type, pushName } = normalized;

    try {
        // 1. Resolve Inbox
        const map = getInstanceInboxMap();
        const inboxId = map[instance];

        if (!inboxId) {
            throw new Error(`ERR_INSTANCE_NOT_FOUND: Instance ${instance} not mapped to any inbox.`);
        }

        // 2. Find or Create Contact (E.164 Format Fix)
        let phone = remoteJid.split('@')[0];
        if (!phone.startsWith('+')) {
            phone = `+${phone}`;
        }

        let contactId = await chatwoot.findContactByPhone(phone, inboxId);

        if (!contactId) {
            contactId = await chatwoot.createContact(inboxId, pushName || phone, phone);
        }

        // 3. Find or Create Conversation (Super Search Strategy)
        let conversationId: number | null = null;

        // Estratégia A: Busca pelo Contact ID
        if (contactId) {
            const existingByContact = await query(
                `SELECT conversation_id FROM conversation_mappings 
                 WHERE contact_id = $1 AND inbox_id = $2 
                 ORDER BY updated_at DESC LIMIT 1`,
                [contactId, inboxId]
            );

            if (existingByContact.rows.length > 0) {
                conversationId = existingByContact.rows[0].conversation_id;
            }
        }

        // Estratégia B: Fallback pelo remote_jid
        if (!conversationId) {
            const existingByJid = await query(
                `SELECT conversation_id FROM conversation_mappings 
                 WHERE remote_jid = $1 AND inbox_id = $2 
                 LIMIT 1`,
                [remoteJid, inboxId]
            );
            if (existingByJid.rows.length > 0) {
                conversationId = existingByJid.rows[0].conversation_id;
            }
        }

        // Create if not found
        if (!conversationId) {
            conversationId = await chatwoot.findOrCreateConversation(inboxId, contactId);
        }

        // 4. Create Message
        let chatwootMessageId: number;

        try {
            const content = type === 'text' ? text : `[Media: ${type}] ${text}`;
            chatwootMessageId = await chatwoot.createIncomingMessage(conversationId, content, {
                original_message_id: messageId
            });
        } catch (err: any) {
            if (err.response?.status === 404) {
                console.warn(`[Inbound] Conversation ${conversationId} appears closed/deleted (404). Creating new thread.`);
                conversationId = await chatwoot.findOrCreateConversation(inboxId, contactId);
                const content = type === 'text' ? text : `[Media: ${type}] ${text}`;
                chatwootMessageId = await chatwoot.createIncomingMessage(conversationId, content, {
                    original_message_id: messageId
                });
            } else {
                throw err;
            }
        }

        // 5. Enqueue Media (Respecting Feature Flags)
        const { FeatureFlagService } = require('../services/feature-flags.service');
        const { QueueService } = require('../services/queue.service');

        // Agora verifica a variável real, sem "forced"
        const isMediaEnabled = FeatureFlagService.isMediaEnabled(instance);

        if (isMediaEnabled && ['image', 'video', 'audio', 'voice', 'document'].includes(type)) {
            await QueueService.enqueueMedia({
                instance,
                messageId,
                conversationId,
                remoteJid,
                mediaType: type,
                correlationId
            });
        }

        // 6. Update DB Mappings
        await query(`
          INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, contact_id, updated_at)
          VALUES ($1, $2, $3, $4, $5, NOW())
          ON CONFLICT (conversation_id) DO UPDATE SET 
            updated_at = NOW(),
            contact_id = EXCLUDED.contact_id,
            instance = EXCLUDED.instance,
            remote_jid = EXCLUDED.remote_jid
        `, [conversationId, inboxId, instance, remoteJid, contactId]);

        await query(`
          INSERT INTO message_mappings (message_id, chatwoot_message_id, conversation_id, instance, direction)
          VALUES ($1, $2, $3, $4, 'inbound')
          ON CONFLICT (message_id) DO NOTHING
        `, [messageId, chatwootMessageId, conversationId, instance]);

        await AuditService.updateStatus(rawEventId, 'processed');

        return { outcome: 'success', chatwootMessageId };
    } catch (error: any) {
        console.error(`[Inbound] Job ${job.id} failed:`, error.message);
        await AuditService.failEvent(rawEventId, {
            message: error.message,
            stack: error.stack,
            response_data: error.response?.data
        });
        throw error;
    }
};