import axios, { AxiosInstance } from 'axios';
import { config } from '../config';

export class EvolutionService {
    private client: AxiosInstance;

    constructor() {
        this.client = axios.create({
            baseURL: config.evolutionBaseUrl,
            headers: {
                'apikey': config.evolutionApiKey,
                'Content-Type': 'application/json'
            },
            timeout: 45000 // 45s de timeout para lidar com downloads pesados ou instabilidade de rede
        });
    }

    /**
     * Envia mensagem de texto para um número no WhatsApp.
     * Usado pelo Outbound Processor.
     */
    async sendText(instance: string, remoteJid: string, text: string): Promise<any> {
        try {
            const res = await this.client.post(`/message/sendText/${instance}`, {
                number: remoteJid,
                text: text
            });
            return res.data;
        } catch (error: any) {
            console.error(`[Evolution] Erro ao enviar texto para ${remoteJid}:`, error.response?.data || error.message);
            throw error;
        }
    }

    /**
     * Baixa a mídia (Imagem/Áudio/Doc) recuperando o Base64 da Evolution.
     * Requer que a Evolution tenha a mensagem salva no banco de dados.
     */
    async downloadMedia(instance: string, messageId: string): Promise<Buffer | null> {
        try {
            console.log(`[Evolution] Baixando mídia da mensagem: ${messageId}`);

            // Endpoint para recuperar o Base64 da mensagem
            const response = await this.client.post(`/chat/getBase64FromMediaMessage/${instance}`, {
                message: {
                    key: {
                        id: messageId
                    }
                },
                convertToMp4: false
            });

            const base64Data = response.data?.base64;

            if (!base64Data) {
                console.error(`[Evolution] Retorno vazio para ID ${messageId}. Resposta:`, response.data);
                return null;
            }

            // Remove o prefixo Data URI se existir (ex: "data:image/jpeg;base64,") para não corromper o arquivo
            const cleanBase64 = base64Data.replace(/^data:.*?;base64,/, "");

            return Buffer.from(cleanBase64, 'base64');

        } catch (error: any) {
            const status = error.response?.status;
            const data = error.response?.data;

            // Tratamento específico para o erro "fetch failed" (comum quando a Evolution não salvou a msg)
            if (status === 400 && data?.response?.message?.includes('fetch failed')) {
                console.error(`[Evolution] ERRO CRÍTICO: A Evolution não conseguiu baixar a mídia do WhatsApp.`);
                console.error(`[DICA] Verifique se 'DATABASE_ENABLED=true' e 'DATABASE_SAVE_DATA_NEW_MESSAGE=true' estão ativos nas variáveis da Evolution API.`);
            } else if (status === 404) {
                console.error(`[Evolution] Mensagem não encontrada no banco da Evolution.`);
            }

            console.error(`[Evolution] Falha técnica no download:`, JSON.stringify(data || error.message));
            return null;
        }
    }
}