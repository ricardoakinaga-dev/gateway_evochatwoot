/**
 * Internal + HTTP error model. Every public error response carries a stable
 * machine-readable code + correlation ID and never leaks secrets.
 */
import type { ReceiptStatus } from './canonical';

export type { ReceiptStatus } from './canonical';

export type ErrorCategory =
  | 'VALIDATION'
  | 'AUTHENTICATION'
  | 'AUTHORIZATION'
  | 'TRANSIENT'
  | 'PERMANENT'
  | 'RATE_LIMIT'
  | 'DEPENDENCY'
  | 'CONFLICT'
  | 'UNKNOWN';

export type PublicErrorCode =
  | 'VALIDATION_ERROR'
  | 'AUTH_ERROR'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'PROVIDER_ERROR'
  | 'CHATWOOT_ERROR'
  | 'RATE_LIMITED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'CONFLICT'
  | 'INTERNAL_ERROR';

export class GatewayError extends Error {
  readonly category: ErrorCategory;
  readonly code: PublicErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    category: ErrorCategory,
    code: PublicErrorCode,
    httpStatus: number,
    message: string,
    opts?: { retryable?: boolean; details?: Record<string, unknown>; cause?: unknown },
  ) {
    super(message);
    this.name = 'GatewayError';
    if (opts?.cause !== undefined) (this as { cause?: unknown }).cause = opts.cause;
    this.category = category;
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = opts?.retryable ?? isRetryableCategory(category);
    this.details = opts?.details;
  }
}

export function isRetryableCategory(c: ErrorCategory): boolean {
  return c === 'TRANSIENT' || c === 'RATE_LIMIT' || c === 'DEPENDENCY' || c === 'UNKNOWN';
}

/**
 * Classify axios-style / provider / dependency failures into the taxonomy.
 * Never throws; unknown shapes => UNKNOWN (retryable, safe default).
 */
export function classifyProviderError(err: unknown): {
  category: ErrorCategory;
  retryable: boolean;
  statusCode?: number;
} {
  if (err instanceof GatewayError) {
    return { category: err.category, retryable: err.retryable };
  }
  const anyErr = err as {
    response?: { status?: number; data?: unknown };
    code?: string;
    message?: string;
  } | null;
  const status: number | undefined = typeof anyErr?.response?.status === 'number' ? anyErr.response.status : undefined;
  if (status !== undefined) {
    if (status === 400 || status === 404 || status === 422) {
      return { category: 'PERMANENT', retryable: false, statusCode: status };
    }
    if (status === 401 || status === 403) {
      return { category: 'AUTHENTICATION', retryable: false, statusCode: status };
    }
    if (status === 409) return { category: 'CONFLICT', retryable: false, statusCode: status };
    if (status === 429) return { category: 'RATE_LIMIT', retryable: true, statusCode: status };
    if (status >= 500) return { category: 'DEPENDENCY', retryable: true, statusCode: status };
    return { category: 'UNKNOWN', retryable: true, statusCode: status };
  }
  const code = typeof anyErr?.code === 'string' ? anyErr.code : '';
  if (
    code === 'ECONNABORTED' ||
    code === 'ETIMEDOUT' ||
    code.startsWith('EAI_') ||
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET'
  ) {
    return { category: 'TRANSIENT', retryable: true };
  }
  const msg = typeof anyErr?.message === 'string' ? anyErr.message : '';
  if (/validation|invalid|bad request|schema/i.test(msg)) {
    return { category: 'VALIDATION', retryable: false };
  }
  return { category: 'UNKNOWN', retryable: true };
}

/** Exponential backoff with jitter. attempt is 1-based. */
export function retryDelayMs(attempt: number, baseMs = 500, maxMs = 60_000): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.random() * exp * 0.25;
  return Math.floor(exp + jitter);
}

/** Monotonic receipt ordering: an older status must never overwrite a newer one. */
const RECEIPT_ORDER: Record<ReceiptStatus, number> = {
  queued: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  unknown: -1,
  failed: 99, // terminal-ish: only a newer failed replaces; failed never regresses a read
};

export function isReceiptProgress(current: ReceiptStatus, next: ReceiptStatus): boolean {
  if (next === 'unknown') return false;
  const cur = RECEIPT_ORDER[current] ?? -1;
  const nxt = RECEIPT_ORDER[next] ?? -1;
  if (current === 'failed' || next === 'failed') return current !== next;
  return nxt > cur;
}

/** Map provider-native receipt strings to canonical statuses. */
export function toCanonicalReceiptStatus(raw: string | undefined | null): ReceiptStatus {
  const s = (raw ?? '').toString().trim().toLowerCase();
  if (['queued', 'queue', 'pending'].includes(s)) return 'queued';
  if (['sent', 'server_ack', 'ack'].includes(s)) return 'sent';
  if (['delivered', 'delivery_ack', 'received'].includes(s)) return 'delivered';
  if (['read', 'seen', 'played'].includes(s)) return 'read';
  if (['failed', 'error', 'undelivered', 'nack'].includes(s)) return 'failed';
  return 'unknown';
}

/** Public HTTP error envelope builder (no secret leakage by construction). */
export function publicError(
  code: PublicErrorCode,
  message: string,
  correlationId: string,
  httpStatus: number,
): { error: { code: PublicErrorCode; message: string; correlation_id: string }; status: number } {
  return { error: { code, message, correlation_id: correlationId }, status: httpStatus };
}
