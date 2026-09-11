/**
 * Webhook + admin authentication.
 * Policy: secrets via headers ONLY (query-string secrets rejected with a
 * documented exception path for legacy Evolution senders during migration).
 * Constant-time comparison; no secret previews in logs or audit rows.
 */
import { timingSafeEqual } from 'crypto';

export type Role = 'health-reader' | 'ops-reader' | 'operator' | 'admin';

const ROLE_RANK: Record<Role, number> = {
  'health-reader': 0,
  'ops-reader': 1,
  operator: 2,
  admin: 3,
};

export function roleSatisfies(have: Role, need: Role): boolean {
  return ROLE_RANK[have] >= ROLE_RANK[need];
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  try {
    return timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/** Extract candidate secret from headers only (never query). */
export function extractHeaderSecret(headers: Record<string, string | string[] | undefined>): {
  secret?: string;
  source?: string;
} {
  const get = (k: string): string | undefined => {
    const v = headers[k] ?? headers[k.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const direct = get('x-cvg-webhook-secret') ?? get('x-api-key') ?? get('apikey');
  if (typeof direct === 'string' && direct.length > 0) {
    return { secret: direct, source: 'header' };
  }
  const auth = get('authorization');
  if (typeof auth === 'string' && auth.length > 0) {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    return { secret: (m?.[1] ?? auth).trim(), source: 'authorization' };
  }
  return {};
}

export function verifySharedSecret(received: string | undefined, expected: string | undefined): boolean {
  if (!received || !expected) return false;
  return safeEqual(received, expected);
}

/**
 * Admin/ops bearer auth. Tokens map to roles; unknown => null.
 * Tokens come from server-side config (OPS_TOKENS_JSON: {token: role}).
 */
export function authenticateOpsToken(
  headers: Record<string, string | string[] | undefined>,
  tokenRoles: Record<string, Role>,
): Role | null {
  const { secret } = extractHeaderSecret(headers);
  if (!secret) return null;
  for (const [token, role] of Object.entries(tokenRoles)) {
    if (safeEqual(secret, token)) return role;
  }
  return null;
}

/** Result of webhook authentication (no secret material included). */
export interface WebhookAuthResult {
  ok: boolean;
  source: 'header' | 'legacy-query' | 'none';
  reason?: string;
}

/**
 * Evolution webhook auth: header-first. Legacy `?apikey=` accepted ONLY when
 * explicitly enabled (ALLOW_LEGACY_QUERY_SECRET=true) for migration, and its
 * use is audited + deprecated. Default: headers only.
 */
export function verifyEvolutionWebhook(opts: {
  headers: Record<string, string | string[] | undefined>;
  queryKey?: unknown;
  expected: string;
  allowLegacyQuery: boolean;
}): WebhookAuthResult {
  const { secret } = extractHeaderSecret(opts.headers);
  if (secret) {
    return verifySharedSecret(secret, opts.expected)
      ? { ok: true, source: 'header' }
      : { ok: false, source: 'header', reason: 'invalid_secret' };
  }
  if (opts.allowLegacyQuery && typeof opts.queryKey === 'string' && opts.queryKey.length > 0) {
    return verifySharedSecret(opts.queryKey, opts.expected)
      ? { ok: true, source: 'legacy-query' }
      : { ok: false, source: 'legacy-query', reason: 'invalid_secret' };
  }
  return { ok: false, source: 'none', reason: opts.queryKey ? 'query_secret_not_accepted' : 'missing_secret' };
}
