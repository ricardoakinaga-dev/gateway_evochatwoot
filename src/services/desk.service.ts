import { createHash, createHmac } from 'crypto';
import type { AxiosInstance } from 'axios';
import { config } from '../config';
import type { CanonicalMessage } from '../domain/canonical';
import { createHardenedClient } from '../infrastructure/http';

export interface DeskDeliveryResult {
  messageId: string;
  conversationId: string;
  isNewConversation?: boolean;
}

type DeskMessageType = 'text' | 'image' | 'audio' | 'video' | 'document' | 'sticker' | 'location' | 'contacts' | 'unknown';

export function buildDeskInboundEvent(canonical: CanonicalMessage, correlationId: string) {
  const supported = new Set(['text', 'image', 'audio', 'video', 'document', 'location']);
  const type: DeskMessageType = canonical.type === 'contact'
    ? 'contacts'
    : canonical.type === 'voice'
      ? 'audio'
      : supported.has(canonical.type)
        ? canonical.type as DeskMessageType
        : 'unknown';
  const fallback = type === 'text' ? '' : `[${canonical.type}]`;
  return {
    contract_version: '1.0.0',
    event_type: 'WA_INBOUND' as const,
    event_id: canonical.providerMessageId,
    correlation_id: correlationId,
    occurred_at: canonical.timestamp,
    tenant: 'cvg',
    provider: 'evolutionapi' as const,
    channel: 'whatsapp' as const,
    payload: {
      instance: canonical.providerInstanceId,
      remoteJid: canonical.remoteJid,
      messageId: canonical.providerMessageId,
      fromMe: canonical.fromMe,
      pushName: canonical.pushName,
      type,
      text: canonical.text?.trim() || fallback,
      media: canonical.media
        ? {
            url: canonical.media.url,
            mimetype: canonical.media.mimeType,
            filename: canonical.media.filename,
          }
        : undefined,
      timestamp: Math.floor(Date.parse(canonical.timestamp) / 1000),
    },
  };
}

export class DeskService {
  private readonly client: AxiosInstance;

  constructor() {
    this.client = createHardenedClient({
      baseURL: config.deskBaseUrl,
      requestTimeoutMs: config.deskTimeoutMs,
      maxRetries: 0,
      maxRedirects: 0,
      service: 'connect-desk',
    });
  }

  async deliverInbound(canonical: CanonicalMessage, correlationId: string, attempt: number): Promise<DeskDeliveryResult> {
    const event = buildDeskInboundEvent(canonical, correlationId);
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const deliveryId = `gw-${createHash('sha256')
      .update(`${canonical.provider}:${canonical.providerInstanceId}:${canonical.providerMessageId}:${attempt}`)
      .digest('hex')
      .slice(0, 48)}`;
    const signature = createHmac('sha256', config.deskWebhookSecret)
      .update(`${timestamp}.${body}`)
      .digest('hex');
    const response = await this.client.post('/gateway/inbound', body, {
      headers: {
        'content-type': 'application/json',
        'x-webhook-signature': `sha256=${signature}`,
        'x-webhook-timestamp': timestamp,
        'x-webhook-event-id': deliveryId,
        'x-correlation-id': correlationId,
      },
    });
    const data = response.data as Partial<DeskDeliveryResult> & { processed?: boolean };
    if (!data.processed || typeof data.messageId !== 'string' || typeof data.conversationId !== 'string') {
      throw new Error('ERR_DESK_INVALID_RESPONSE: inbound delivery did not return durable identifiers');
    }
    return {
      messageId: data.messageId,
      conversationId: data.conversationId,
      isNewConversation: data.isNewConversation,
    };
  }
}
