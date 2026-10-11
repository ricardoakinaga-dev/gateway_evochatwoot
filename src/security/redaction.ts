/**
 * Structured secret + PII redaction. Logging and forensic storage are
 * different concerns: logs get redacted values, the audit store keeps
 * controlled data behind authenticated access.
 */
const SECRET_KEYS = [
  'apikey',
  'api_key',
  'api_access_token',
  'authorization',
  'x-api-key',
  'x-cvg-webhook-secret',
  'webhook_secret',
  'webhooksecret',
  'token',
  'secret',
  'password',
  'passwd',
  'cookie',
  'set-cookie',
  'client_secret',
  'access_token',
  'refresh_token',
];

const PII_KEYS = ['phone_number', 'phone', 'remotejid', 'remote_jid', 'content', 'text', 'body', 'caption', 'vcard'];

function isSecretKey(k: string): boolean {
  const key = k.toLowerCase();
  return SECRET_KEYS.some((s) => key === s || key.includes(s));
}

export interface RedactOptions {
  /** Include PII keys (phone/content) redaction for logs. Default true. */
  pii?: boolean;
  /** Keys to force-keep (use sparingly, never secrets). */
  keep?: string[];
}

/** Deep-clone + redact an arbitrary value. Never throws. */
export function redactObject<T>(value: T, opts?: RedactOptions): T {
  const pii = opts?.pii ?? true;
  const keep = new Set((opts?.keep ?? []).map((k) => k.toLowerCase()));
  try {
    return redactValue(value, pii, keep, 0) as T;
  } catch {
    return '[unredactable]' as unknown as T;
  }
}

function redactValue(v: unknown, pii: boolean, keep: Set<string>, depth: number): unknown {
  if (depth > 12) return '[depth-limit]';
  if (v === null || v === undefined) return v;
  if (typeof v === 'string') return v;
  if (typeof v !== 'object') return v;
  if (Buffer.isBuffer(v)) return `[buffer:${v.length}B]`;
  if (Array.isArray(v)) return v.slice(0, 50).map((i) => redactValue(i, pii, keep, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const lk = k.toLowerCase();
    if (!keep.has(lk) && isSecretKey(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (pii && !keep.has(lk) && PII_KEYS.includes(lk)) {
      out[k] = redactPiiScalar(val);
      continue;
    }
    out[k] = redactValue(val, pii, keep, depth + 1);
  }
  return out;
}

function redactPiiScalar(v: unknown): unknown {
  if (typeof v !== 'string') return '[REDACTED]';
  if (v.length <= 4) return '****';
  // Keep last 2 chars for operational correlation, drop the rest.
  return `****${v.slice(-2)}`;
}

/** Shorten a phone for logs: +551199...88. Never full number in logs. */
export function maskPhone(phone: string | undefined | null): string {
  if (!phone) return 'unknown';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `+${digits.slice(0, 2)}****${digits.slice(-2)}`;
}

/** Mask a JID for logs. */
export function maskJid(jid: string | undefined | null): string {
  if (!jid) return 'unknown';
  const [user, server] = jid.split('@');
  if (!server) return '****';
  const u = (user ?? '').replace(/\D/g, '');
  return u.length >= 4 ? `+${u.slice(0, 2)}****${u.slice(-2)}@${server}` : `****@${server}`;
}

/** Sanitize an error for persistence/exposure: message + code, no stacks with secrets. */
export function safeErrorSummary(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const extra = err as Error & { response?: { status?: number; data?: unknown }; code?: string };
    return redactObject({
      message: err.message.slice(0, 500),
      name: err.name,
      code: extra.code,
      status: extra.response?.status,
      data: extra.response?.data,
    }) as Record<string, unknown>;
  }
  return redactObject({ message: String(err).slice(0, 500) }) as Record<string, unknown>;
}

/** Strip credentials and query-string secrets from a URL for logging. */
export function sanitizeUrlForLog(url: string): string {
  const querySanitized = url.replace(/([?&])(apikey|api_key|token|secret|signature)=[^&#]*/gi, '$1$2=***');
  try {
    const parsed = new URL(querySanitized);
    if (parsed.password) parsed.password = 'REDACTED';
    return parsed.toString();
  } catch {
    return querySanitized.replace(/(\/\/[^/:@\s]+:)[^@/\s]+@/g, '$1REDACTED@');
  }
}
