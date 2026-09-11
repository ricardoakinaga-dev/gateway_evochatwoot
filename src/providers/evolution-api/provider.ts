/**
 * EvolutionApiProvider — the ONLY WhatsApp transport implemented in this phase.
 * All Evolution HTTP + normalization lives behind the WhatsAppProvider contract;
 * processors must use ProviderRouter, never this class (or EvolutionService) directly.
 *
 * Implemented against the REAL Evolution API surface used in production:
 *  - POST /message/sendText/:instance {number, text}
 *  - POST /message/sendMedia/:instance {number, mediatype, mimetype, caption, media}
 *  - POST /message/sendWhatsAppAudio/:instance {number, audio} (voice note / PTT)
 *  - POST /chat/getBase64FromMediaMessage/:instance {message:{key:{id}}, convertToMp4}
 *  - GET  /instance/connectionState/:instance
 * No endpoints are invented: media outbound uses the documented sendMedia family.
 */
import { createHash } from 'crypto';
import { config } from '../../config';
import type { ProviderCapabilities } from '../../domain/canonical';
import type {
  DownloadMediaInput,
  InstanceStatus,
  MediaResult,
  SendDocumentInput,
  SendMediaInput,
  SendResult,
  SendTextInput,
  WebhookVerificationInput,
  WhatsAppProvider,
} from '../contracts';
import { EvolutionApiNormalizer } from './normalizer';
import { createHardenedClient } from '../../infrastructure/http';
import { verifyEvolutionWebhook } from '../../security/auth';
import { toProviderNumber } from '../../domain/identifiers';
import type { AxiosInstance } from 'axios';

const CAPABILITIES: ProviderCapabilities = {
  text: true,
  image: true,
  audio: true,
  voice: true,
  video: true,
  document: true,
  reply: true,
  reaction: false, // received+typed; sending reactions not certified
  location: true, // received+typed; sending under certification
  contact: true, // received+typed; sending under certification
  receipts: true,
};

function toNumber(remoteJid: string): string {
  // Centralized JID → digits path (§18); never ad-hoc split here.
  return toProviderNumber(remoteJid);
}

export class EvolutionApiProvider implements WhatsAppProvider {
  readonly name = 'evolution-api';
  private client: AxiosInstance;

  constructor(
    opts?: { baseURL?: string; apiKey?: string },
    log?: (level: 'warn' | 'error', msg: string, ctx: Record<string, unknown>) => void,
  ) {
    this.client = createHardenedClient({
      baseURL: opts?.baseURL ?? config.evolutionBaseUrl,
      headers: { apikey: opts?.apiKey ?? config.evolutionApiKey, 'Content-Type': 'application/json' },
      requestTimeoutMs: config.evolutionTimeoutMs,
      maxRetries: 2,
      service: 'evolution',
      log,
    });
  }

  capabilities(): ProviderCapabilities {
    return { ...CAPABILITIES };
  }

  async sendText(input: SendTextInput): Promise<SendResult> {
    const res = await this.client.post(
      `/message/sendText/${encodeURIComponent(input.instance)}`,
      {
        number: toNumber(input.toRemoteJid),
        text: input.text,
        ...(input.quotedMessageId ? { quoted: { key: { id: input.quotedMessageId } } } : {}),
      },
      { headers: { 'x-correlation-id': input.correlationId } },
    );
    return { providerMessageId: extractMsgId(res.data), raw: undefined, accepted: true };
  }

  async sendImage(input: SendMediaInput): Promise<SendResult> {
    return this.sendMediaFamily(input, 'image');
  }

  async sendVideo(input: SendMediaInput): Promise<SendResult> {
    return this.sendMediaFamily(input, 'video');
  }

  async sendDocument(input: SendDocumentInput): Promise<SendResult> {
    return this.sendMediaFamily(input, 'document');
  }

  async sendAudio(input: SendMediaInput): Promise<SendResult> {
    return this.sendMediaFamily(input, 'audio');
  }

  async sendVoice(input: SendMediaInput): Promise<SendResult> {
    // WhatsApp voice notes (PTT): Evolution exposes a dedicated audio endpoint.
    const media = await this.mediaPayload(input);
    const res = await this.client.post(
      `/message/sendWhatsAppAudio/${encodeURIComponent(input.instance)}`,
      { number: toNumber(input.toRemoteJid), audio: media },
      { headers: { 'x-correlation-id': input.correlationId } },
    );
    return { providerMessageId: extractMsgId(res.data), accepted: true };
  }

  private async sendMediaFamily(
    input: SendMediaInput,
    mediatype: 'image' | 'video' | 'document' | 'audio',
  ): Promise<SendResult> {
    const media = await this.mediaPayload(input);
    const res = await this.client.post(
      `/message/sendMedia/${encodeURIComponent(input.instance)}`,
      {
        number: toNumber(input.toRemoteJid),
        mediatype,
        mimetype: input.mimeType,
        caption: input.caption ?? '',
        media,
        fileName: input.filename,
        ...(input.quotedMessageId ? { quoted: { key: { id: input.quotedMessageId } } } : {}),
      },
      { headers: { 'x-correlation-id': input.correlationId } },
    );
    return { providerMessageId: extractMsgId(res.data), accepted: true };
  }

  private async mediaPayload(input: SendMediaInput): Promise<string> {
    if (input.buffer) return input.buffer.toString('base64');
    if (input.storagePath) {
      const { readFile } = await import('fs/promises');
      const buf = await readFile(input.storagePath);
      return buf.toString('base64');
    }
    throw new Error('sendMedia requires buffer or storagePath');
  }

  async downloadMedia(input: DownloadMediaInput): Promise<MediaResult | null> {
    const res = await this.client.post(
      `/chat/getBase64FromMediaMessage/${encodeURIComponent(input.instance)}`,
      { message: { key: { id: input.providerMessageId } }, convertToMp4: false },
      {
        headers: { 'x-correlation-id': input.correlationId },
        timeout: config.mediaDownloadTimeoutMs,
        // Bound the HTTP body itself; the decoded buffer is capped again below.
        maxBodyLength: Math.ceil(config.mediaMaxBytes * 1.4) + 1024,
        maxContentLength: Math.ceil(config.mediaMaxBytes * 1.4) + 1024,
      },
    );
    const base64 = (res.data as { base64?: string } | undefined)?.base64;
    if (!base64) return null;
    const clean = base64.replace(/^data:.*?;base64,/, '');
    // Pre-decode size guard (§15): reject before allocating the buffer.
    // base64 → bytes ≈ len * 3/4.
    if (Math.ceil((clean.length * 3) / 4) > config.mediaMaxBytes) {
      throw new Error(
        `ERR_MEDIA_OVERSIZE: decoded size would exceed ${config.mediaMaxBytes} bytes (base64 len ${clean.length})`,
      );
    }
    const buffer = Buffer.from(clean, 'base64');
    if (buffer.length > config.mediaMaxBytes) {
      throw new Error(`ERR_MEDIA_OVERSIZE: decoded ${buffer.length} bytes exceeds ${config.mediaMaxBytes}`);
    }
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const data = res.data as { mimetype?: string; fileName?: string };
    return {
      buffer,
      mimeType: typeof data.mimetype === 'string' ? data.mimetype : undefined,
      filename: typeof data.fileName === 'string' ? data.fileName : undefined,
      sizeBytes: buffer.length,
      sha256,
    };
  }

  async getInstanceStatus(instance: string): Promise<InstanceStatus> {
    const res = await this.client.get(`/instance/connectionState/${encodeURIComponent(instance)}`);
    const data = res.data as { state?: string; instance?: { state?: string } };
    const state = data?.state ?? data?.instance?.state ?? 'unknown';
    return { instance, state, connected: state === 'open' };
  }

  async verifyWebhook(input: WebhookVerificationInput): Promise<boolean> {
    const headers: Record<string, string | string[] | undefined> = {};
    for (const [k, v] of Object.entries(input.headers)) headers[k.toLowerCase()] = v;
    const result = verifyEvolutionWebhook({
      headers,
      expected: config.webhookSecretEvolution,
      allowLegacyQuery: config.allowLegacyQuerySecret,
    });
    return result.ok;
  }

  async normalizeWebhook(input: unknown): Promise<ReturnType<typeof EvolutionApiNormalizer.normalize>> {
    return EvolutionApiNormalizer.normalize(input);
  }
}

function extractMsgId(data: unknown): string | undefined {
  const d = data as { key?: { id?: string }; messageID?: string; id?: string } | null;
  if (!d || typeof d !== 'object') return undefined;
  return (
    d.key?.id ??
    (typeof d.messageID === 'string' ? d.messageID : undefined) ??
    (typeof d.id === 'string' ? d.id : undefined)
  );
}
