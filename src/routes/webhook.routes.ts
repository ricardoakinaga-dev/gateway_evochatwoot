import { FastifyInstance } from 'fastify';
import { config } from '../config';
import { AuditService } from '../services/audit.service';
import { DedupeService } from '../services/dedupe.service';
import { QueueService } from '../services/queue.service';
import { EvolutionNormalizer } from '../services/evolution.normalizer';
import { v4 as uuidv4 } from 'uuid';
// import { getWebhookSecret, maskSecret } from '../utils/auth'; // Comentado para usar lógica explícita

export async function webhookRoutes(fastify: FastifyInstance) {

    // MAIN EVOLUTION HANDLER (Unified)
    const evolutionHandler = async (req: any, reply: any) => {
        const correlationId = (req.id as string) || uuidv4();
        const rawBody = req.body as any;

        // Path / Event Fix:
        const pathWildcard = req.params['*'];
        if (pathWildcard && !rawBody.event) {
            rawBody.event = pathWildcard.replace(/\//g, '.');
        }

        // ============================================================
        // 1. AUTHENTICATION (BLINDADA)
        // ============================================================

        // A. Tenta pegar da URL (?apikey=...) - Prioridade conforme seus logs
        const queryKey = (req.query as any)?.apikey;

        // B. Tenta pegar dos Headers
        const headerKey = req.headers['apikey'] ||
            req.headers['x-api-key'] ||
            req.headers['x-cvg-webhook-secret'] ||
            req.headers['authorization']?.replace('Bearer ', '');

        // Define quem é a chave recebida
        const receivedKey = (queryKey || headerKey) as string;

        // Define quem é a chave esperada (Tenta config, se falhar tenta env direto)
        const expectedKey = config.webhookSecretEvolution || process.env.WEBHOOK_SECRET_EVOLUTION || process.env.EVOLUTION_API_KEY;

        // LOG DE DEBUG (Para você ver no EasyPanel)
        // Isso vai mostrar exatamente o porquê do 403 se acontecer
        req.log.info({
            msg: '[AUTH DEBUG]',
            received: receivedKey ? '*** (Presente)' : 'MISSING',
            // Dica: Se quiser ver a senha no log para testar, troque '***' por receivedKey (cuidado em produção)
            received_preview: receivedKey ? receivedKey.substring(0, 5) + '...' : 'null',
            expected_preview: expectedKey ? expectedKey.substring(0, 5) + '...' : 'null',
            match: receivedKey === expectedKey,
            source: queryKey ? 'query' : (headerKey ? 'header' : 'none')
        });

        if (!receivedKey || receivedKey !== expectedKey) {
            await AuditService.createEvent({
                provider: 'evolutionapi',
                event_type: 'AUTH_FAIL',
                payload_raw: rawBody,
                correlation_id: correlationId,
                status: 'failed',
                last_error: { msg: 'Invalid Secret', expected_partial: expectedKey?.substring(0, 3) }
            });
            return reply.status(403).send({ error: 'Unauthorized - Senha incorreta' });
        }
        // ============================================================

        // 2. NORMALIZE
        const normalized = EvolutionNormalizer.normalize(rawBody);
        if (!normalized) {
            await AuditService.createEvent({
                provider: 'evolutionapi',
                event_type: 'INVALID_PAYLOAD',
                payload_raw: rawBody,
                correlation_id: correlationId,
                status: 'ignored',
                last_error: { msg: 'Normalization failed' }
            });
            return reply.send({ status: 'ignored_invalid' });
        }

        // 3. PERSIST (Audit)
        const rawEventId = await AuditService.createEvent({
            provider: 'evolutionapi',
            event_type: 'WA_INBOUND',
            instance: normalized.instance,
            message_id: normalized.messageId,
            remote_jid: normalized.remoteJid,
            payload_raw: normalized,
            correlation_id: correlationId,
            status: 'received'
        });

        // 4. DEDUPE
        const dedupeKey = `dedupe:${normalized.instance}:${normalized.messageId}`;
        const isDupe = await DedupeService.acquireLock(dedupeKey, config.dedupeTtlSeconds);

        if (!isDupe) {
            await AuditService.updateStatus(rawEventId, 'duplicate', { msg: 'Duplicate event' });
            return reply.send({ status: 'duplicate', correlation_id: correlationId });
        }

        // 5. ENQUEUE
        await QueueService.enqueueInbound({
            rawEventId,
            normalized,
            correlationId
        });

        await AuditService.updateStatus(rawEventId, 'enqueued');
        return reply.send({ status: 'queued', correlation_id: correlationId });
    };

    // Fastify Wildcard Route for Evolution
    fastify.all('/evolution/*', evolutionHandler);
    fastify.all('/evolution', evolutionHandler);

    // CHATWOOT OUTBOUND HANDLER (Mantido igual)
    fastify.post('/chatwoot', async (req, reply) => {
        const body = req.body as any;
        const correlationId = (req.id as string) || uuidv4();

        const secret = req.headers['x-cvg-webhook-secret'] || (req.query as any).token;
        if (secret !== config.webhookSecretChatwoot) {
            return reply.status(403).send({ error: 'Unauthorized' });
        }

        if (body.event !== 'message_created' || body.message_type !== 'outgoing' || body.sender?.type !== 'user') {
            return reply.send({ status: 'ignored' });
        }

        const conversationId = body.conversation.id;
        const messageId = body.id;

        const rawEventId = await AuditService.createEvent({
            provider: 'chatwoot',
            event_type: 'CW_OUTBOUND',
            message_id: String(messageId),
            payload_raw: body,
            correlation_id: correlationId,
            status: 'received'
        });

        const dedupeKey = `dedupe:cw:${conversationId}:${messageId}`;
        if (!await DedupeService.acquireLock(dedupeKey)) {
            await AuditService.updateStatus(rawEventId, 'duplicate');
            return reply.send({ status: 'duplicate' });
        }

        await QueueService.enqueueOutbound({
            rawEventId,
            conversationId,
            messageId,
            content: body.content,
            inboxId: body.inbox.id,
            accountId: body.account.id
        });

        await AuditService.updateStatus(rawEventId, 'enqueued');
        return reply.send({ status: 'queued' });
    });
}