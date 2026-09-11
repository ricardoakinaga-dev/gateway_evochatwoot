/**
 * Legacy EvolutionService — compatibility façade over EvolutionApiProvider.
 * Preserved so existing imports keep working; new code uses ProviderRouter.
 * @deprecated Use getProviderRouter().current() instead.
 */
import type { AxiosInstance } from 'axios';
import { createHardenedClient } from '../infrastructure/http';
import { config } from '../config';

export class EvolutionService {
  private client: AxiosInstance;

  constructor() {
    this.client = createHardenedClient({
      baseURL: config.evolutionBaseUrl,
      headers: { apikey: config.evolutionApiKey, 'Content-Type': 'application/json' },
      requestTimeoutMs: Math.max(config.evolutionTimeoutMs, 30_000),
      maxRetries: 1,
      service: 'evolution-legacy',
    });
  }

  async sendText(instance: string, remoteJid: string, text: string): Promise<unknown> {
    const res = await this.client.post(`/message/sendText/${encodeURIComponent(instance)}`, {
      number: remoteJid,
      text,
    });
    return res.data;
  }

  async downloadMedia(instance: string, messageId: string): Promise<Buffer | null> {
    try {
      const response = await this.client.post(
        `/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`,
        { message: { key: { id: messageId } }, convertToMp4: false },
        { timeout: config.mediaDownloadTimeoutMs },
      );
      const base64Data = (response.data as { base64?: string } | undefined)?.base64;
      if (!base64Data) return null;
      const cleanBase64 = base64Data.replace(/^data:.*?;base64,/, '');
      return Buffer.from(cleanBase64, 'base64');
    } catch {
      return null;
    }
  }
}
