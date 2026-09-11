/**
 * Canonical domain model — provider-independent messaging contracts.
 * After normalization, core logic works ONLY with these types.
 * Raw provider payloads are retained in the event store for forensics.
 */

export const CANONICAL_SCHEMA_VERSION = 1;

export type Direction = 'inbound' | 'outbound';

export type CanonicalMessageType =
  | 'text'
  | 'image'
  | 'audio'
  | 'voice'
  | 'video'
  | 'document'
  | 'reaction'
  | 'location'
  | 'contact'
  | 'receipt'
  | 'unknown'
  | 'unsupported';

export interface CanonicalMedia {
  providerMediaId?: string;
  mimeType?: string;
  filename?: string;
  sizeBytes?: number;
  caption?: string;
  sha256?: string;
  /** Download URL supplied by provider (untrusted — SSRF policy applies). */
  url?: string;
}

export interface CanonicalMessage {
  eventId: string;
  provider: string;
  providerInstanceId: string;
  providerMessageId: string;
  direction: Direction;
  remoteJid: string;
  /** Normalized E.164 phone when derivable, else undefined. */
  phone?: string;
  pushName?: string;
  fromMe: boolean;
  type: CanonicalMessageType;
  text?: string;
  media?: CanonicalMedia;
  quotedMessageId?: string;
  timestamp: string; // ISO-8601 UTC
  providerMetadata?: Record<string, unknown>;
}

/** Generic versioned event envelope for queue + audit + replay. */
export interface EventEnvelope<T = unknown> {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  provider: string;
  providerInstanceId?: string;
  correlationId: string;
  causationId?: string;
  occurredAt: string;
  receivedAt: string;
  payload: T;
}

export function makeEnvelope<T>(init: {
  eventType: string;
  provider: string;
  providerInstanceId?: string;
  correlationId: string;
  causationId?: string;
  occurredAt?: string;
  payload: T;
}): EventEnvelope<T> {
  const now = new Date().toISOString();
  return {
    eventId: init.causationId ?? `evt_${Date.now().toString(36)}`,
    eventType: init.eventType,
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    provider: init.provider,
    providerInstanceId: init.providerInstanceId,
    correlationId: init.correlationId,
    causationId: init.causationId,
    occurredAt: init.occurredAt ?? now,
    receivedAt: now,
    payload: init.payload,
  };
}

/** Message lifecycle state machine (terminal: PROCESSED, FAILED, DEADLETTER, IGNORED, DUPLICATE). */
export type MessageState =
  | 'RECEIVED'
  | 'VALIDATED'
  | 'ENQUEUED'
  | 'PROCESSING'
  | 'RETRYING'
  | 'PROCESSED'
  | 'FAILED'
  | 'DEADLETTER'
  | 'IGNORED'
  | 'DUPLICATE';

const MESSAGE_TRANSITIONS: Record<MessageState, readonly MessageState[]> = {
  RECEIVED: ['VALIDATED', 'IGNORED', 'DUPLICATE'],
  VALIDATED: ['ENQUEUED', 'IGNORED'],
  ENQUEUED: ['PROCESSING', 'DUPLICATE'],
  PROCESSING: ['PROCESSED', 'RETRYING', 'FAILED', 'IGNORED', 'DUPLICATE'],
  RETRYING: ['PROCESSING', 'FAILED', 'DEADLETTER'],
  FAILED: ['RETRYING', 'DEADLETTER'],
  PROCESSED: [],
  DEADLETTER: ['ENQUEUED'],
  IGNORED: [],
  DUPLICATE: [],
};

export function isLegalMessageTransition(from: MessageState, to: MessageState): boolean {
  return MESSAGE_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Media lifecycle (inbound + outbound unified). */
export type MediaState =
  | 'PENDING'
  | 'DOWNLOADING'
  | 'FETCHING'
  | 'VALIDATING'
  | 'STORED'
  | 'ATTACHING'
  | 'ATTACHED'
  | 'SENDING'
  | 'SENT'
  | 'FAILED'
  | 'DEADLETTER';

const MEDIA_TRANSITIONS: Record<MediaState, readonly MediaState[]> = {
  PENDING: ['DOWNLOADING', 'FETCHING', 'FAILED'],
  DOWNLOADING: ['VALIDATING', 'FAILED'],
  FETCHING: ['VALIDATING', 'FAILED'],
  VALIDATING: ['STORED', 'ATTACHING', 'SENDING', 'FAILED'],
  STORED: ['ATTACHING', 'FAILED'],
  ATTACHING: ['ATTACHED', 'FAILED'],
  ATTACHED: [],
  SENDING: ['SENT', 'FAILED'],
  SENT: [],
  FAILED: ['PENDING', 'DEADLETTER'],
  DEADLETTER: ['PENDING'],
};

export function isLegalMediaTransition(from: MediaState, to: MediaState): boolean {
  return MEDIA_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Canonical receipt statuses (monotonic order defined in receipts module). */
export type ReceiptStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'unknown';

/** Provider capability declaration — only tested capabilities are true. */
export interface ProviderCapabilities {
  text: boolean;
  image: boolean;
  audio: boolean;
  voice: boolean;
  video: boolean;
  document: boolean;
  reply: boolean;
  reaction: boolean;
  location: boolean;
  contact: boolean;
  receipts: boolean;
}
