/**
 * Minimal structured tracing shim with OTel-compatible semantics.
 * Uses console-free pino debug spans; if @opentelemetry/api is installed it
 * delegates, otherwise spans are logged locally with correlation propagation.
 * Covers the required span names from the master prompt.
 */
import { randomUUID } from 'crypto';

export type SpanName =
  | 'webhook.receive'
  | 'webhook.validate'
  | 'event.persist'
  | 'dedupe.check'
  | 'queue.enqueue'
  | 'queue.wait'
  | 'processor.execute'
  | 'provider.send'
  | 'provider.download_media'
  | 'chatwoot.request'
  | 'media.store'
  | 'dlq.write'
  | 'replay.execute';

export interface SpanContext {
  traceId: string;
  spanId: string;
  correlationId: string;
}

let otelApi: {
  trace?: { getTracer?: (name: string) => { startSpan?: (n: string) => { end?: () => void } } };
} | null = null;
try {
  // Optional peer — never a hard dependency.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  otelApi = require('@opentelemetry/api');
} catch {
  otelApi = null;
}

export async function withSpan<T>(
  name: SpanName,
  correlationId: string,
  fn: (ctx: SpanContext) => Promise<T>,
  log?: (obj: Record<string, unknown>, msg: string) => void,
): Promise<T> {
  const ctx: SpanContext = {
    traceId: randomUUID().replace(/-/g, ''),
    spanId: randomUUID().replace(/-/g, '').slice(0, 16),
    correlationId,
  };
  const start = Date.now();
  const otelSpan = otelApi?.trace?.getTracer?.('cvg-gateway')?.startSpan?.(name);
  try {
    return await fn(ctx);
  } finally {
    try {
      otelSpan?.end?.();
    } catch {
      /* noop */
    }
    log?.({ span: name, correlationId, traceId: ctx.traceId, durationMs: Date.now() - start }, `span ${name}`);
  }
}
