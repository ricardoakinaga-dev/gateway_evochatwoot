/**
 * WhatsApp provider boundary. Core processors depend ONLY on this contract.
 * Future providers (Evolution Go, Cloud API, …) implement this interface —
 * see docs/provider-extension-guide.md.
 */
import type { CanonicalMessage, ProviderCapabilities } from '../domain/canonical';

export interface SendTextInput {
  instance: string;
  toRemoteJid: string;
  text: string;
  quotedMessageId?: string;
  correlationId: string;
}

export interface SendMediaInput {
  instance: string;
  toRemoteJid: string;
  /** Trusted local path or Buffer source — never an untrusted remote URL. */
  buffer?: Buffer;
  storagePath?: string;
  filename: string;
  mimeType: string;
  caption?: string;
  quotedMessageId?: string;
  correlationId: string;
}

export interface SendDocumentInput extends SendMediaInput {
  filename: string;
}

export interface DownloadMediaInput {
  instance: string;
  providerMessageId: string;
  correlationId: string;
}

export interface MediaResult {
  buffer: Buffer;
  mimeType?: string;
  filename?: string;
  sizeBytes: number;
  sha256: string;
}

export interface SendResult {
  providerMessageId?: string;
  raw?: unknown;
  accepted: boolean;
}

export interface InstanceStatus {
  instance: string;
  state: string;
  connected: boolean;
  raw?: unknown;
}

export interface WebhookVerificationInput {
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer | string;
}

export interface WhatsAppProvider {
  readonly name: string;
  capabilities(): ProviderCapabilities;
  sendText(input: SendTextInput): Promise<SendResult>;
  sendImage(input: SendMediaInput): Promise<SendResult>;
  sendAudio(input: SendMediaInput): Promise<SendResult>;
  sendVoice(input: SendMediaInput): Promise<SendResult>;
  sendVideo(input: SendMediaInput): Promise<SendResult>;
  sendDocument(input: SendDocumentInput): Promise<SendResult>;
  downloadMedia(input: DownloadMediaInput): Promise<MediaResult | null>;
  getInstanceStatus(instance: string): Promise<InstanceStatus>;
  verifyWebhook(input: WebhookVerificationInput): Promise<boolean>;
  /** Returns CanonicalMessage, or null when the event is ignorable (not an error). */
  normalizeWebhook(input: unknown): Promise<CanonicalMessage | null>;
}
