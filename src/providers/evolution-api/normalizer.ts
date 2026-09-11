/**
 * Evolution API webhook normalizer → CanonicalMessage.
 * Covers: text, image, audio, voice (ptt), video, document, reaction,
 * location, contact, receipts/status, instance events; everything else →
 * typed `unknown`/`unsupported`, never null-by-crash.
 */
import { randomUUID } from 'crypto';
import type { CanonicalMessage, CanonicalMessageType } from '../../domain/canonical';
import { normalizeContact } from '../../domain/identifiers';

interface EvolutionPayload {
  event?: string;
  type?: string;
  instance?: string;
  sender?: string;
  data?: Record<string, unknown>;
  [k: string]: unknown;
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function pickMessageText(msg: Record<string, unknown>): {
  type: CanonicalMessageType;
  text?: string;
  media?: CanonicalMessage['media'];
  quoted?: string;
} {
  const m = (k: string) => asRecord(msg[k]);
  if (str(msg['conversation'])) return { type: 'text', text: str(msg['conversation']) };
  if (msg['extendedTextMessage']) {
    const e = m('extendedTextMessage');
    return {
      type: 'text',
      text: str(e['text']),
      quoted: str(asRecord(e['contextInfo'])['stanzaId']),
    };
  }
  if (msg['imageMessage']) {
    const im = m('imageMessage');
    return {
      type: 'image',
      text: str(im['caption']),
      media: {
        mimeType: str(im['mimetype']),
        filename: str(im['fileName']),
        sizeBytes: typeof im['fileLength'] === 'number' ? (im['fileLength'] as number) : undefined,
        caption: str(im['caption']),
        url: str(im['url']),
        providerMediaId: str(im['mediaKey']) ?? str(im['directPath']),
      },
    };
  }
  if (msg['audioMessage'] || msg['pttMessage']) {
    const a = msg['audioMessage'] ? m('audioMessage') : m('pttMessage');
    const ptt = a['ptt'] === true || msg['pttMessage'] !== undefined;
    return {
      type: ptt ? 'voice' : 'audio',
      media: {
        mimeType: str(a['mimetype']),
        sizeBytes: typeof a['fileLength'] === 'number' ? (a['fileLength'] as number) : undefined,
        url: str(a['url']),
        providerMediaId: str(a['mediaKey']) ?? str(a['directPath']),
      },
    };
  }
  if (msg['videoMessage']) {
    const v = m('videoMessage');
    return {
      type: 'video',
      text: str(v['caption']),
      media: {
        mimeType: str(v['mimetype']),
        filename: str(v['fileName']),
        sizeBytes: typeof v['fileLength'] === 'number' ? (v['fileLength'] as number) : undefined,
        caption: str(v['caption']),
        url: str(v['url']),
        providerMediaId: str(v['mediaKey']) ?? str(v['directPath']),
      },
    };
  }
  if (msg['documentMessage']) {
    const d = m('documentMessage');
    return {
      type: 'document',
      text: str(d['caption']),
      media: {
        mimeType: str(d['mimetype']),
        filename: str(d['fileName']) ?? str(d['title']),
        sizeBytes: typeof d['fileLength'] === 'number' ? (d['fileLength'] as number) : undefined,
        caption: str(d['caption']),
        url: str(d['url']),
        providerMediaId: str(d['mediaKey']) ?? str(d['directPath']),
      },
    };
  }
  if (msg['reactionMessage']) {
    const r = m('reactionMessage');
    return { type: 'reaction', text: str(r['text']), quoted: str(r['keyId'] ?? asRecord(r['key'])['id']) };
  }
  if (msg['locationMessage'] || msg['liveLocationMessage']) {
    const l = msg['locationMessage'] ? m('locationMessage') : m('liveLocationMessage');
    const lat = l['degreesLatitude'];
    const lng = l['degreesLongitude'];
    return {
      type: 'location',
      text: typeof lat === 'number' && typeof lng === 'number' ? `${lat},${lng}` : str(l['name']),
    };
  }
  if (msg['contactMessage'] || msg['contactsArrayMessage']) {
    const c = msg['contactMessage'] ? m('contactMessage') : m('contactsArrayMessage');
    return { type: 'contact', text: str(c['displayName']) ?? str(c['vcard']) };
  }
  if (msg['protocolMessage']) return { type: 'unsupported', text: 'protocolMessage' };
  const keys = Object.keys(msg);
  if (keys.length === 0) return { type: 'unknown' };
  const first = keys[0] as string;
  // Explicit unsupported set (non-goals + non-messaging signals)
  if (/call|button|template|poll|sticker|event/i.test(first)) {
    return { type: 'unsupported', text: first };
  }
  return { type: 'unknown', text: first };
}

export class EvolutionApiNormalizer {
  static normalize(input: unknown): CanonicalMessage | null {
    if (typeof input !== 'object' || input === null) return null;
    const payload = input as EvolutionPayload;
    const event = str(payload.event) ?? str(payload.type) ?? '';

    // Receipts / status updates
    if (/^(messages\.update|message\.ack|messages\.ack|send\.update|status)/i.test(event)) {
      return this.normalizeReceipt(payload);
    }
    // Instance lifecycle → unsupported-but-typed (audited, not processed as message)
    if (/^(connection\.update|instance|qrcode|status\.instance)/i.test(event)) {
      return null; // ignorable transport signal, not a message
    }
    // Message upserts (incl. legacy shapes)
    if (event === '' || /message|upsert|notify/i.test(event)) {
      return this.normalizeMessage(payload);
    }
    // Unknown event family → null (audited upstream as ignored-known)
    return null;
  }

  private static normalizeMessage(payload: EvolutionPayload): CanonicalMessage | null {
    const data = asRecord(payload.data ?? payload);
    const key = asRecord(data['key'] ?? (payload as Record<string, unknown>)['key']);
    const messageId = str(key['id']) ?? str(data['id']);
    const remoteJidRaw = str(key['remoteJid']) ?? str(key['remoteJidAlt']) ?? str(data['remoteJid']);
    if (!messageId || !remoteJidRaw) return null;
    const contact = normalizeContact(remoteJidRaw);
    if (!contact) return null;

    const instance = str(payload.instance) ?? str(payload.sender) ?? str(data['instance']) ?? 'unknown';
    const fromMe = key['fromMe'] === true || data['fromMe'] === true;
    const msg = asRecord(data['message']);
    const { type, text, media, quoted } = pickMessageText(msg);
    const tsRaw = data['messageTimestamp'];
    const tsMs = typeof tsRaw === 'number' ? tsRaw * 1000 : Date.now();

    return {
      eventId: randomUUID(),
      provider: 'evolution-api',
      providerInstanceId: instance,
      providerMessageId: messageId,
      direction: fromMe ? 'outbound' : 'inbound',
      remoteJid: contact.remoteJid,
      phone: contact.phone,
      pushName: str(data['pushName']),
      fromMe,
      type,
      text,
      media,
      quotedMessageId: quoted,
      timestamp: new Date(tsMs).toISOString(),
      providerMetadata: { event: str(payload.event) ?? str(payload.type) },
    };
  }

  private static normalizeReceipt(payload: EvolutionPayload): CanonicalMessage | null {
    const data = asRecord(payload.data ?? payload);
    const key = asRecord(data['key']);
    const messageId = str(key['id']) ?? str(data['messageId'] ?? data['id']);
    const remoteJidRaw = str(key['remoteJid']) ?? str(data['remoteJid']);
    if (!messageId || !remoteJidRaw) return null;
    const contact = normalizeContact(remoteJidRaw);
    if (!contact) return null;
    const instance = str(payload.instance) ?? str(payload.sender) ?? 'unknown';
    const statusRaw = str(data['status']) ?? str(data['ack']) ?? str(data['type']) ?? 'unknown';
    return {
      eventId: randomUUID(),
      provider: 'evolution-api',
      providerInstanceId: instance,
      providerMessageId: messageId,
      direction: 'outbound',
      remoteJid: contact.remoteJid,
      phone: contact.phone,
      fromMe: true,
      type: 'receipt',
      text: String(statusRaw),
      timestamp: new Date().toISOString(),
      providerMetadata: { receipt: statusRaw },
    };
  }
}

/** Backwards-compatible legacy shape used by existing processors during migration. */
export interface LegacyNormalized {
  instance: string;
  messageId: string;
  remoteJid: string;
  type: string;
  text: string;
  fromMe: boolean;
  timestamp: number;
  pushName: string;
}

export function toLegacy(c: CanonicalMessage): LegacyNormalized {
  return {
    instance: c.providerInstanceId,
    messageId: c.providerMessageId,
    remoteJid: c.remoteJid,
    type: c.type,
    text: c.text ?? '',
    fromMe: c.fromMe,
    timestamp: Date.parse(c.timestamp),
    pushName: c.pushName ?? '',
  };
}
