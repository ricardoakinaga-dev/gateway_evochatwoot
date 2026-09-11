/**
 * Lightweight fixed-window rate limiter (in-memory, per process).
 * Webhook endpoints need burst tolerance for legitimate provider retries;
 * limits are intentionally generous and documented in config.
 */
export interface RateLimitOptions {
  max: number;
  windowMs: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(opts: RateLimitOptions) {
    this.max = opts.max;
    this.windowMs = opts.windowMs;
  }

  /** Returns true when the request is allowed. */
  allow(key: string, now = Date.now()): boolean {
    const b = this.buckets.get(key);
    if (!b || now >= b.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      this.sweep(now);
      return true;
    }
    b.count += 1;
    return b.count <= this.max;
  }

  retryAfterMs(key: string, now = Date.now()): number {
    const b = this.buckets.get(key);
    if (!b) return 0;
    return Math.max(0, b.resetAt - now);
  }

  private sweep(now: number): void {
    if (this.buckets.size < 10_000) return;
    for (const [k, b] of this.buckets) {
      if (now >= b.resetAt) this.buckets.delete(k);
    }
  }
}

/** Client IP honoring X-Forwarded-For when behind a trusted proxy. */
export function clientIp(forwardedFor: unknown, socketIp: string | undefined, trustProxy: boolean): string {
  if (trustProxy && typeof forwardedFor === 'string' && forwardedFor.length > 0) {
    const first = forwardedFor.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return (socketIp ?? 'unknown').slice(0, 64);
}
