import axios, { AxiosInstance } from 'axios';
import FormData from 'form-data'; // Importante para envio de arquivos
import { config } from '../config';

export class ChatwootService {
    private client: AxiosInstance;

    constructor() {
        this.client = axios.create({
            baseURL: config.chatwootBaseUrl,
            headers: {
                'api_access_token': config.chatwootApiToken,
                'Content-Type': 'application/json'
            },
            timeout: 30000 // Timeout para uploads
        });
    }

    /**
     * NOVO MÉTODO: Busca detalhes da conversa.
     * Necessário para o Outbound descobrir o telefone quando o payload vem vazio.
     */
    async getConversation(conversationId: number | string): Promise<any> {
        try {
            const res = await this.client.get(`/api/v1/accounts/${config.chatwootAccountId}/conversations/${conversationId}`);
            return res.data;
        } catch (error: any) {
            console.error(`[Chatwoot] Erro ao buscar conversa ${conversationId}:`, error.message);
            throw error;
        }
    }

    async findContactByPhone(phone: string, inboxId: number): Promise<number | null> {
        try {
            const res = await this.client.get(`/api/v1/accounts/${config.chatwootAccountId}/contacts/search`, {
                params: { q: phone }
            });
            if (res.data.payload && res.data.payload.length > 0) {
                return res.data.payload[0].id;
            }
            return null;
        } catch (e) {
            console.error('Error finding contact', e);
            return null;
        }
    }

    async createContact(inboxId: number, name: string, phone: string): Promise<number> {
        const res = await this.client.post(`/api/v1/accounts/${config.chatwootAccountId}/contacts`, {
            inbox_id: inboxId,
            name: name,
            phone_number: phone
        });
        return res.data.payload.contact.id;
    }

    async findOrCreateConversation(inboxId: number, contactId: number): Promise<number> {
        try {
            const res = await this.client.get(`/api/v1/accounts/${config.chatwootAccountId}/conversations`, {
                params: {
                    inbox_id: inboxId,
                    contact_id: contactId,
                    status: 'open'
                }
            });

            if (res.data.data && res.data.data.meta.count > 0) {
                return res.data.data.payload[0].id;
            }
        } catch (e) {
            // Ignore search error, fallback to creation
        }

        const res = await this.client.post(`/api/v1/accounts/${config.chatwootAccountId}/conversations`, {
            inbox_id: inboxId,
            contact_id: contactId,
            status: 'open'
        });
        return res.data.id;
    }

    async createIncomingMessage(conversationId: number, content: string, privateMeta?: any): Promise<number> {
        const res = await this.client.post(`/api/v1/accounts/${config.chatwootAccountId}/conversations/${conversationId}/messages`, {
            content: content,
            message_type: 'incoming',
            private: false,
            private_meta: privateMeta
        });
        return res.data.id;
    }

    /**
     * Faz o upload real do arquivo para o Chatwoot usando FormData
     * (Mantido o original que funciona com Buffer)
     */
    async uploadAttachment(conversationId: number, buffer: Buffer, filename: string): Promise<number> {
        try {
            const form = new FormData();
            form.append('content', ''); // Chatwoot as vezes exige content vazio
            form.append('message_type', 'incoming');
            form.append('private', 'false');
            // 'attachments[]' é a chave que o Rails/Chatwoot espera
            form.append('attachments[]', buffer, filename);

            // Importante: Precisamos pegar os headers gerados pelo form-data (boundary)
            // e sobrescrever o 'application/json' padrão do client
            const requestHeaders = {
                ...form.getHeaders(),
                'api_access_token': config.chatwootApiToken
            };

            const res = await this.client.post(
                `/api/v1/accounts/${config.chatwootAccountId}/conversations/${conversationId}/messages`,
                form,
                { headers: requestHeaders }
            );

            return res.data.id;
        } catch (error: any) {
            console.error('[Chatwoot] Upload Failed:', error.response?.data || error.message);
            throw error;
        }
    }
}