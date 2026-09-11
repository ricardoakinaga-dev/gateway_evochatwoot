/**
 * Hardened HTTP client factory: explicit timeouts, bounded redirects,
 * classified retries with backoff+jitter, correlation propagation, safe logging.
 */
import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { classifyProviderError, retryDelayMs, GatewayError } from '../domain/errors';
import { redactObject } from '../security/redaction';

export interface HardenedClientOptions {
  baseURL: string;
  /** Static headers (tokens are NEVER logged). */
  headers?: Record<string, string>;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxRetries?: number;
  maxRedirects?: number;
  service: string;
  log?: (level: 'warn' | 'error', msg: string, ctx: Record<string, unknown>) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function createHardenedClient(opts: HardenedClientOptions): AxiosInstance {
  const client = axios.create({
    baseURL: opts.baseURL,
    headers: opts.headers,
    timeout: opts.requestTimeoutMs ?? 15_000,
    maxRedirects: opts.maxRedirects ?? 2,
    // axios has no separate connect timeout; transitional clarifies intent.
    transitional: { clarifyTimeoutError: true },
  });

  const maxRetries = opts.maxRetries ?? 2;

  client.interceptors.request.use((cfg) => {
    const cid = (cfg.headers?.['x-correlation-id'] as string | undefined) ?? undefined;
    if (!cid) {
      (cfg.headers as Record<string, string>)['x-correlation-id'] = `gen-${Date.now().toString(36)}`;
    }
    return cfg;
  });

  client.interceptors.response.use(
    (res) => res,
    async (err) => {
      const cfg = (err?.config ?? {}) as AxiosRequestConfig & { __retryCount?: number };
      const { category, retryable } = classifyProviderError(err);
      const attempt = cfg.__retryCount ?? 0;
      const idempotent = !cfg.method || ['get', 'head', 'options', 'put', 'delete'].includes(cfg.method.toLowerCase());
      // Only auto-retry idempotent requests at the transport layer; POST sends are
      // retried at the job level behind outbound-intent guards (see idempotency.service).
      if (retryable && idempotent && attempt < maxRetries && category !== 'AUTHENTICATION') {
        cfg.__retryCount = attempt + 1;
        await sleep(retryDelayMs(attempt + 1));
        return client.request(cfg);
      }
      if (retryable && !idempotent && attempt < 1 && category === 'RATE_LIMIT') {
        cfg.__retryCount = attempt + 1;
        await sleep(retryDelayMs(attempt + 1, 1000));
        return client.request(cfg);
      }
      const status = err?.response?.status as number | undefined;
      const safeData = redactObject(err?.response?.data);
      opts.log?.('warn', `[${opts.service}] request failed`, {
        category,
        status,
        url: redactUrl(cfg.url),
        data: safeData,
      });
      if (status === 429) {
        throw new GatewayError('RATE_LIMIT', 'PROVIDER_ERROR', 429, `${opts.service} rate limited`, {
          retryable: true,
          cause: err,
        });
      }
      throw err;
    },
  );

  return client;
}

function redactUrl(url: string | undefined): string {
  if (!url) return '';
  return url.replace(/([?&])(apikey|api_key|token|secret)=[^&]*/gi, '$1$2=***');
}
