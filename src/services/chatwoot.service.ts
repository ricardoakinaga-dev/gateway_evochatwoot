/**
 * Chatwoot adapter — the ONLY module that speaks Chatwoot HTTP.
 * Centralizes auth, timeouts, retry classification, contact/conversation
 * lifecycle, incoming messages with gateway-origin markers (loop prevention),
 * and attachment uploads.
 */
import FormData from 'form-data';
import { config } from '../config';
import { createHardenedClient } from '../infrastructure/http';
import type { AxiosInstance } from 'axios';

export const GATEWAY_ORIGIN_MARKER = 'cvg-gateway';
export const GATEWAY_VERSION = '2.0.0';

function accountPath(p: string): string {
  return `/api/v1/accounts/${config.chatwootAccountId}${p}`;
}

export interface ChatwootWebhookMessage {
  event?: string;
  id?: number | string;
  message_type?: string;
  content?: string | null;
  private?: boolean;
  sender?: { type?: string; id?: number };
  conversation?: { id?: number | string; inbox_id?: number | string; meta?: { sender?: { phone_number?: string } } };
  inbox?: { id?: number | string };
  account?: { id?: number | string };
  content_attributes?: Record<string, unknown>;
  private_meta?: Record<string, unknown>;
  attachments?: Array<{ file_type?: string; data_url?: string }>;
}

/** Loop-prevention: gateway-created messages must never re-enter outbound. */
export function isGatewayOrigin(msg: ChatwootWebhookMessage): boolean {
  const meta = msg.private_meta ?? msg.content_attributes;
  if (meta && typeof meta === 'object') {
    const source = (meta as Record<string, unknown>)['source'];
    if (source === GATEWAY_ORIGIN_MARKER) return true;
    if ((meta as Record<string, unknown>)['gateway_origin'] === true) return true;
  }
  return false;
}

/** Outbound eligibility: outgoing, non-private, human user, not gateway-origin. */
export function isOutboundEligible(msg: ChatwootWebhookMessage): { eligible: boolean; reason?: string } {
  if (msg.event && msg.event !== 'message_created') return { eligible: false, reason: 'event_not_message_created' };
  if (msg.message_type === 'incoming') return { eligible: false, reason: 'incoming' };
  if (msg.private === true) return { eligible: false, reason: 'private_note' };
  if (isGatewayOrigin(msg)) return { eligible: false, reason: 'gateway_origin' };
  const senderType = msg.sender?.type;
  if (senderType && senderType !== 'user') return { eligible: false, reason: `sender_${senderType}` };
  if (msg.conversation?.id === undefined || msg.conversation?.id === null) {
    return { eligible: false, reason: 'missing_conversation' };
  }
  const hasContent = (msg.content ?? '').trim().length > 0 || (msg.attachments?.length ?? 0) > 0;
  if (!hasContent) return { eligible: false, reason: 'empty' };
  return { eligible: true };
}

export class ChatwootService {
  private client: AxiosInstance;

  constructor() {
    this.client = createHardenedClient({
      baseURL: config.chatwootBaseUrl,
      headers: { api_access_token: config.chatwootApiToken, 'Content-Type': 'application/json' },
      requestTimeoutMs: config.chatwootTimeoutMs,
      maxRetries: 2,
      service: 'chatwoot',
    });
  }

  async getConversation(conversationId: number | string): Promise<Record<string, unknown>> {
    const res = await this.client.get(accountPath(`/conversations/${conversationId}`));
    return res.data as Record<string, unknown>;
  }

  async findContactByPhone(phone: string, _inboxId: number): Promise<number | null> {
    try {
      const res = await this.client.get(accountPath('/contacts/search'), { params: { q: phone } });
      const data = res.data as { payload?: Array<{ id: number }> };
      if (data.payload && data.payload.length > 0) return data.payload[0]?.id ?? null;
      return null;
    } catch {
      return null;
    }
  }

  async createContact(inboxId: number, name: string, phone: string): Promise<number> {
    const res = await this.client.post(accountPath('/contacts'), {
      inbox_id: inboxId,
      name: name.slice(0, 120),
      phone_number: phone,
    });
    const data = res.data as { payload?: { contact?: { id: number } }; id?: number };
    const id = data.payload?.contact?.id ?? data.id;
    if (!id) throw new Error('ERR_CHATWOOT_CONTACT_CREATE: missing id');
    return id;
  }

  async findOrCreateConversation(inboxId: number, contactId: number): Promise<number> {
    try {
      const res = await this.client.get(accountPath('/conversations'), {
        params: { inbox_id: inboxId, contact_id: contactId, status: 'open' },
      });
      const data = res.data as { data?: { meta?: { count?: number }; payload?: Array<{ id: number }> } };
      if (data.data?.meta?.count && data.data.meta.count > 0 && data.data.payload?.[0]?.id) {
        return data.data.payload[0].id;
      }
    } catch {
      /* fall through to creation */
    }
    const res = await this.client.post(accountPath('/conversations'), {
      inbox_id: inboxId,
      contact_id: contactId,
      status: 'open',
    });
    const data = res.data as { id: number };
    return data.id;
  }

  private gatewayMeta(extra?: Record<string, unknown>): Record<string, unknown> {
    return {
      source: GATEWAY_ORIGIN_MARKER,
      gateway_version: GATEWAY_VERSION,
      ...(extra ?? {}),
    };
  }

  async createIncomingMessage(
    conversationId: number,
    content: string,
    opts?: { originalMessageId?: string; quotedMessageId?: string },
  ): Promise<number> {
    const res = await this.client.post(accountPath(`/conversations/${conversationId}/messages`), {
      content: content.slice(0, 10000),
      message_type: 'incoming',
      private: false,
      content_attributes: this.gatewayMeta(
        opts?.originalMessageId ? { original_message_id: opts.originalMessageId } : undefined,
      ),
    });
    const data = res.data as { id: number };
    return data.id;
  }

  /**
   * Side-effect reconciliation (§20): find a gateway-created message by the
   * stable original provider message id stored in content_attributes.
   * Used on job retry/replay BEFORE creating a new message, so a crash between
   * Chatwoot-create and mapping-save does not duplicate. Throws on transport
   * failure (caller fails closed and retries later). Returns null when absent.
   * Residual limit: Chatwoot has no native idempotent-create; two concurrent
   * FIRST attempts are serialized by the inbound advisory lock instead.
   */
  async findMessageByOriginalId(conversationId: number, originalMessageId: string): Promise<number | null> {
    const res = await this.client.get(accountPath(`/conversations/${conversationId}/messages`));
    const data = res.data as unknown;
    const list: Array<Record<string, unknown>> = Array.isArray(data)
      ? (data as Array<Record<string, unknown>>)
      : Array.isArray((data as { payload?: unknown }).payload)
        ? ((data as { payload: Array<Record<string, unknown>> }).payload as Array<Record<string, unknown>>)
        : Array.isArray((data as { data?: { payload?: unknown } }).data?.payload)
          ? ((data as { data: { payload: Array<Record<string, unknown>> } }).data.payload as Array<
              Record<string, unknown>
            >)
          : [];
    for (const m of list.slice(-50)) {
      const attrs = (m['content_attributes'] ?? m['contentAttributes']) as Record<string, unknown> | undefined;
      if (attrs && attrs['original_message_id'] === originalMessageId && typeof m['id'] === 'number') {
        return m['id'] as number;
      }
    }
    return null;
  }

  async uploadAttachment(
    conversationId: number,
    buffer: Buffer,
    filename: string,
    opts?: { caption?: string; originalMessageId?: string },
  ): Promise<number> {
    const form = new FormData();
    form.append('content', (opts?.caption ?? '').slice(0, 2000));
    form.append('message_type', 'incoming');
    form.append('private', 'false');
    form.append('content_attributes[source]', GATEWAY_ORIGIN_MARKER);
    // Stable original id (§20): lets retries reconcile instead of duplicating.
    if (opts?.originalMessageId) {
      form.append('content_attributes[original_message_id]', opts.originalMessageId);
    }
    form.append('attachments[]', buffer, filename);
    const res = await this.client.post(accountPath(`/conversations/${conversationId}/messages`), form, {
      headers: { ...form.getHeaders(), api_access_token: config.chatwootApiToken },
      timeout: Math.max(config.chatwootTimeoutMs, 30_000),
      maxBodyLength: config.mediaMaxBytes,
    });
    const data = res.data as { id: number };
    return data.id;
  }
}
