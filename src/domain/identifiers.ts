/**
 * Identifier normalization layer. Do NOT assume remoteJid.split('@')[0] is enough.
 * Raw provider identity is always preserved separately for forensics.
 */
import { createHash, randomUUID } from 'crypto';

/** Normalize a WhatsApp remote JID: strips device suffixes (lid/phone:device). */
export function normalizeJid(rawJid: string): { user: string; server: string; normalized: string } | null {
  if (!rawJid || typeof rawJid !== 'string') return null;
  const trimmed = rawJid.trim();
  // Accept user@server or user:device@server or user.device@server variants.
  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;
  let user = trimmed.slice(0, at);
  const server = trimmed.slice(at + 1).toLowerCase();
  // Strip device suffix: "5511999998888:12" or "5511999998888.12"
  const devSep = user.search(/[:.]/);
  if (devSep > 0) user = user.slice(0, devSep);
  user = user.replace(/[^\dA-Za-z]/g, '');
  if (!user || !server || !server.includes('.')) return null;
  return { user, server, normalized: `${user}@${server}` };
}

/** Normalize phone digits to E.164-ish form. Returns null when invalid. */
export function normalizePhone(input: string | undefined | null): string | null {
  if (!input || typeof input !== 'string') return null;
  const digits = input.replace(/\D/g, '');
  // Strip WhatsApp group/status suffixes accidentally passed in
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

/** Derive phone from a (normalized) JID user part when it is all digits. */
export function phoneFromJidUser(user: string): string | null {
  if (!/^\d{8,15}$/.test(user)) return null;
  return `+${user}`;
}

/** Full contact resolution: JID -> { normalized JID, phone? }. */
export function normalizeContact(rawJid: string): {
  remoteJid: string;
  phone: string | undefined;
} | null {
  const parsed = normalizeJid(rawJid);
  if (!parsed) return null;
  const phone = phoneFromJidUser(parsed.user) ?? undefined;
  return { remoteJid: parsed.normalized, phone };
}

/**
 * Derive E.164 phone from ANY raw JID (device suffixes handled). Central path
 * for JID → phone (§18); provider adapters and processors must use this
 * instead of ad-hoc `split('@')[0]`.
 */
export function phoneFromJid(rawJid: string): string | null {
  const parsed = normalizeJid(rawJid);
  if (!parsed) return null;
  return phoneFromJidUser(parsed.user);
}

/**
 * Digits-only recipient number for provider send APIs. Prefers normalized JID
 * parsing; falls back to raw digit extraction so group/status-style IDs still
 * produce a best-effort recipient instead of crashing.
 */
export function toProviderNumber(rawJid: string): string {
  const parsed = typeof rawJid === 'string' ? normalizeJid(rawJid) : null;
  if (parsed && /^\d+$/.test(parsed.user)) return parsed.user;
  return (rawJid ?? '').toString().replace(/\D/g, '');
}

/**
 * Deterministic dedupe key. Hash avoids ambiguous concatenation and keeps
 * Redis key length bounded. Format v1: "v1:<sha256(provider|instance|id|kind|direction)>".
 */
export function buildDedupeKey(parts: {
  provider: string;
  instance: string;
  id: string;
  kind: string;
  direction: 'inbound' | 'outbound';
}): string {
  const canonical = [parts.provider, parts.instance, parts.id, parts.kind, parts.direction]
    .map((s) => s.trim().toLowerCase())
    .join('|');
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 32);
  return `v1:${hash}`;
}

/** Validate or mint a correlation ID (accept only UUID-ish from trusted callers). */
export function ensureCorrelationId(candidate: unknown): string {
  if (typeof candidate === 'string' && /^[0-9a-fA-F-]{8,64}$/.test(candidate)) return candidate;
  return randomUUID();
}

/** Sanitize an external filename to a safe basename (no dirs, no traversal). */
export function sanitizeFilename(raw: string | undefined | null, fallback = 'attachment'): string {
  const base = (raw ?? '')
    .split(/[\\/]/)
    .pop() // drop any directory components
    ?.replace(/\0/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  const cleaned = base && base !== '.' && base !== '..' ? base : fallback;
  return cleaned;
}

/** Internal storage key — never derived from external filenames. */
export function buildStorageKey(prefix = 'media'): string {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${prefix}/${y}/${m}/${day}/${randomUUID()}`;
}
