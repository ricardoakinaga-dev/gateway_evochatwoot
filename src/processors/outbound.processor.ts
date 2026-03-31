import { Job } from 'bullmq';
import { EvolutionService } from '../services/evolution.service';
import { ChatwootService } from '../services/chatwoot.service';
import { query } from '../services/pg';
import { AuditService } from '../services/audit.service';
import { getInstanceInboxMap } from '../config';

const evolution = new EvolutionService();
const chatwoot = new ChatwootService();

// --- ATENÇÃO: A palavra 'export' abaixo é obrigatória ---
export const outboundProcessor = async (job: Job) => {
    const rawData = job.data;

    // Extração de dados (com suporte a camelCase e snake_case)
    const conversationId = rawData.conversation?.id || rawData.conversationId;
    const content = rawData.content;
    const chatwootMessageId = rawData.id || rawData.messageId;

    // Busca robusta do Inbox ID
    const inboxId = rawData.inbox?.id ||
        rawData.conversation?.inbox_id ||
        rawData.inbox_id ||
        rawData.inboxId;

    // Ignora mensagens de entrada ou privadas
    const messageType = rawData.message_type || rawData.messageType;
    if (messageType === 'incoming' || rawData.private) {
        return { status: 'skipped', reason: 'incoming_or_private' };
    }

    if (!conversationId || !content) {
        return { status: 'skipped', reason: 'invalid_payload' };
    }

    try {
        let instance: string | null = null;
        let remote_jid: string | null = null;

        // 1. Tenta achar o mapeamento no banco (Rápido)
        const res = await query(`
            SELECT instance, remote_jid FROM conversation_mappings 
            WHERE conversation_id = $1 LIMIT 1
        `, [conversationId]);

        // Verificação segura de rowCount para evitar erro TS
        if ((res.rowCount || 0) > 0) {
            instance = res.rows[0].instance;
            remote_jid = res.rows[0].remote_jid;
        } else {
            // 2. Não achou? Vamos descobrir (Lento/API)
            console.log(`[Outbound] Conversa ${conversationId} nova. Buscando dados...`);

            if (!inboxId) {
                console.error('[Outbound] PAYLOAD SEM INBOX ID:', JSON.stringify(rawData));
                throw new Error('ERR_MISSING_INBOX_ID: ID da caixa de entrada não encontrado.');
            }

            // A. Descobre a Instância
            const map = getInstanceInboxMap();
            instance = Object.keys(map).find(key => String(map[key]) === String(inboxId)) || null;

            if (!instance) {
                throw new Error(`ERR_NO_INSTANCE: Inbox ${inboxId} não mapeado no config.`);
            }

            // B. Descobre o Telefone (Correção para Payload vazio)
            let phoneNumber = rawData.conversation?.meta?.sender?.phone_number ||
                rawData.sender?.phone_number;

            // Se não veio telefone no payload, busca na API do Chatwoot
            if (!phoneNumber) {
                console.log(`[Outbound] Telefone não veio no payload. Consultando API do Chatwoot...`);
                // IMPORTANTE: Certifique-se que você atualizou o chatwoot.service.ts com o método getConversation
                const convData = await chatwoot.getConversation(conversationId);

                phoneNumber = convData.meta?.sender?.phone_number;

                if (!phoneNumber) {
                    console.error('[Outbound] API Chatwoot retornou:', JSON.stringify(convData.meta));
                    throw new Error('ERR_PHONE_NOT_FOUND_API: Conversa no Chatwoot não tem telefone cadastrado.');
                }
            }

            // Limpeza e criação do Remote JID
            const cleanPhone = phoneNumber.replace(/\D/g, '');
            remote_jid = `${cleanPhone}@s.whatsapp.net`;

            console.log(`[Outbound] Vínculo criado: Inbox ${inboxId} -> ${instance} -> ${cleanPhone}`);

            // C. Salva no banco
            await query(`
                INSERT INTO conversation_mappings (conversation_id, inbox_id, instance, remote_jid, updated_at)
                VALUES ($1, $2, $3, $4, NOW())
                ON CONFLICT (conversation_id) DO UPDATE SET
                   instance = EXCLUDED.instance,
                   remote_jid = EXCLUDED.remote_jid
            `, [conversationId, inboxId, instance, remote_jid]);
        }

        // 3. Enviar
        console.log(`[Outbound] Enviando para ${remote_jid} via ${instance}...`);

        if (!instance || !remote_jid) throw new Error("Dados de envio incompletos.");

        const evoResponse = await evolution.sendText(instance, remote_jid, content);
        const wamid = evoResponse?.key?.id;

        if (wamid) {
            await query(`
                INSERT INTO message_mappings (message_id, chatwoot_message_id, conversation_id, instance, direction)
                VALUES ($1, $2, $3, $4, 'outbound')
                ON CONFLICT (message_id) DO NOTHING
            `, [wamid, chatwootMessageId, conversationId, instance]);
        }

        if (job.data.rawEventId) {
            await AuditService.updateStatus(job.data.rawEventId, 'processed', { wamid });
        }

        return { outcome: 'success', wamid };

    } catch (error: any) {
        console.error(`[Outbound] Erro Job ${job.id}:`, error.message);
        if (job.data.rawEventId) {
            await AuditService.failEvent(job.data.rawEventId, { message: error.message });
        }
        throw error;
    }
};