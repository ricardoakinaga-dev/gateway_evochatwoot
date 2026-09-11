/**
 * @deprecated Legacy header helper. New code uses src/security/auth.ts
 * (extractHeaderSecret + verifySharedSecret, constant-time).
 */
export function getWebhookSecret(headers: Record<string, unknown>): { secret?: string; source?: string } {
  const pick = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
  const direct = pick(headers['x-cvg-webhook-secret']) ?? pick(headers['apikey']) ?? pick(headers['x-api-key']);
  if (direct) {
    return { secret: direct, source: 'header' };
  }
  const auth = headers['authorization'];
  if (typeof auth === 'string' && auth.length > 0) {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    return { secret: (m?.[1] ?? auth).trim(), source: 'authorization' };
  }
  return {};
}

export function maskSecret(secret?: string): string {
  if (!secret) return 'undefined';
  return '****';
}
