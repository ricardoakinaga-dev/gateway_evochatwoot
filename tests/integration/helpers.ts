/**
 * Integration harness (§25): real PostgreSQL (app pool, migrated DB) +
 * in-process fake Evolution / Chatwoot HTTP servers (node:http, no new deps).
 *
 * Every suite probes its infra and SKIPS gracefully when unavailable, so
 * `npm run test:integration` is green-with-skips locally and fully live in CI
 * (see .github/workflows/ci.yml integration job + docker-compose.test.yml).
 * Skipped-live gates stay NOT_VERIFIED per the zero-fake-pass policy.
 */
import { type TestContext } from 'node:test';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import { randomUUID } from 'crypto';
import { query } from '../../src/services/pg';
import { pingRedis } from '../../src/services/queue.service';

export async function pgUp(timeoutMs = 5000): Promise<boolean> {
  try {
    await Promise.race([
      query('SELECT 1'),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function redisUp(timeoutMs = 5000): Promise<boolean> {
  try {
    return (await pingRedis(timeoutMs)).ok;
  } catch {
    return false;
  }
}

/** Skip the current test with a standard reason when infra is missing. */
export async function requirePg(t: TestContext): Promise<boolean> {
  if (await pgUp()) return true;
  t.skip('no live PostgreSQL — run with compose.test / CI (gate stays NOT_VERIFIED)');
  return false;
}

export async function requireRedis(t: TestContext): Promise<boolean> {
  if (await redisUp()) return true;
  t.skip('no live Redis — run with compose.test / CI (gate stays NOT_VERIFIED)');
  return false;
}

export function uid(prefix = 't'): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length });
  res.end(payload);
}

export interface FakeEvolutionOpts {
  port: number;
  /** Fail the next N sends with status (then succeed). */
  failSends?: { times: number; status: number };
  sendDelayMs?: number;
  base64?: string;
}

export interface EvolutionSend {
  instance: string;
  kind: string;
  body: Record<string, unknown>;
}

/** Minimal fake Evolution API: send + download + status endpoints with request log. */
export function startFakeEvolution(opts: FakeEvolutionOpts): Promise<{
  sends: EvolutionSend[];
  close: () => Promise<void>;
}> {
  const sends: EvolutionSend[] = [];
  let counter = 0;
  let failuresLeft = opts.failSends?.times ?? 0;
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'GET' && parts[0] === 'instance' && parts[1] === 'connectionState') {
        json(res, 200, { state: 'open', instance: { state: 'open' } });
        return;
      }
      if (req.method === 'POST' && parts[0] === 'chat' && parts[1] === 'getBase64FromMediaMessage') {
        json(res, 200, { base64: opts.base64 ?? Buffer.from('fakemedia').toString('base64'), mimetype: 'image/jpeg' });
        return;
      }
      if (req.method === 'POST' && parts[0] === 'message' && parts.length >= 3) {
        const kind = parts[1] as string;
        const instance = decodeURIComponent(parts[2] as string);
        const raw = await readBody(req);
        if (opts.sendDelayMs) await new Promise((r) => setTimeout(r, opts.sendDelayMs));
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          json(res, opts.failSends?.status ?? 500, { error: 'injected failure' });
          return;
        }
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        } catch {
          body = { _unparsed: raw.length };
        }
        sends.push({ instance, kind, body });
        counter += 1;
        json(res, 200, { key: { id: `WAMID-TEST-${counter}` } });
        return;
      }
      json(res, 404, { error: 'not found' });
    } catch {
      json(res, 500, { error: 'mock error' });
    }
  });
  return new Promise((resolve) => {
    server.listen(opts.port, '127.0.0.1', () =>
      resolve({ sends, close: () => new Promise((r) => server.close(() => r())) }),
    );
  });
}

export interface FakeChatwootOpts {
  port: number;
  contactId?: number;
  conversationId?: number;
  failCreates?: { times: number; status: number };
  createDelayMs?: number;
  recentMessages?: Array<{ id: number; content_attributes?: Record<string, unknown> }>;
}

export interface ChatwootCreate {
  conversationId: number;
  body: Record<string, unknown>;
  originalMessageId: string | null;
  hadAttachment: boolean;
}

/** Minimal fake Chatwoot API + request log + programmable failures. */
export function startFakeChatwoot(opts: FakeChatwootOpts): Promise<{
  creates: ChatwootCreate[];
  conversationsCreated: number;
  close: () => Promise<void>;
}> {
  const creates: ChatwootCreate[] = [];
  // Messages visible to GET .../messages (seeded + created), enabling
  // side-effect reconciliation tests via original_message_id.
  const visible: Array<{ id: number; content_attributes?: Record<string, unknown> }> = [...(opts.recentMessages ?? [])];
  let conversationsCreated = 0;
  let msgId = 1000;
  let failuresLeft = opts.failCreates?.times ?? 0;
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const parts = url.pathname.split('/').filter(Boolean);
      // parts: api v1 accounts <id> ...
      const tail = parts.slice(4);
      const raw = await readBody(req);
      const ctype = String(req.headers['content-type'] ?? '');
      if (req.method === 'GET' && tail[0] === 'contacts' && tail[1] === 'search') {
        const q = url.searchParams.get('q') ?? '';
        if (opts.contactId && q.replace(/\D/g, '').length >= 8) json(res, 200, { payload: [{ id: opts.contactId }] });
        else json(res, 200, { payload: [] });
        return;
      }
      if (req.method === 'POST' && tail[0] === 'contacts') {
        json(res, 200, { payload: { contact: { id: opts.contactId ?? 4242 } } });
        return;
      }
      if (tail[0] === 'conversations' && tail.length === 1) {
        if (req.method === 'GET') {
          json(res, 200, { data: { meta: { count: 0 }, payload: [] } });
          return;
        }
        conversationsCreated += 1;
        json(res, 200, { id: opts.conversationId ?? 777 });
        return;
      }
      if (tail[0] === 'conversations' && tail[2] === 'messages' && req.method === 'GET') {
        json(res, 200, { payload: visible });
        return;
      }
      if (tail[0] === 'conversations' && tail[2] === 'messages' && req.method === 'POST') {
        if (opts.createDelayMs) await new Promise((r) => setTimeout(r, opts.createDelayMs));
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          json(res, opts.failCreates?.status ?? 500, { error: 'injected failure' });
          return;
        }
        const conversationId = Number(tail[1]);
        msgId += 1;
        let originalMessageId: string | null = null;
        let hadAttachment = false;
        if (ctype.includes('application/json')) {
          try {
            const body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
            const attrs = body['content_attributes'] as Record<string, unknown> | undefined;
            if (attrs && typeof attrs['original_message_id'] === 'string') {
              originalMessageId = attrs['original_message_id'] as string;
            }
            visible.push({ id: msgId, content_attributes: { ...(attrs ?? {}), source: 'cvg-gateway' } });
            creates.push({ conversationId, body, originalMessageId, hadAttachment: false });
          } catch {
            creates.push({ conversationId, body: {}, originalMessageId, hadAttachment: false });
          }
        } else {
          // Minimal multipart parse: fields + attachment presence.
          const text = raw.toString('latin1');
          const m = /name="content_attributes\[original_message_id\]"\r\n\r\n([^\r]+)/.exec(text);
          if (m?.[1]) originalMessageId = m[1].trim();
          hadAttachment = text.includes('name="attachments[]"');
          visible.push({
            id: msgId,
            content_attributes: { source: 'cvg-gateway', original_message_id: originalMessageId },
          });
          creates.push({ conversationId, body: { _multipart: true }, originalMessageId, hadAttachment });
        }
        json(res, 200, { id: msgId });
        return;
      }
      if (req.method === 'GET' && tail[0] === 'conversations' && tail.length === 2) {
        json(res, 200, { id: Number(tail[1]), meta: { sender: { phone_number: '+5511999998888' } } });
        return;
      }
      json(res, 404, { error: 'not found' });
    } catch {
      json(res, 500, { error: 'mock error' });
    }
  });
  return new Promise((resolve) => {
    server.listen(opts.port, '127.0.0.1', () =>
      resolve({
        creates,
        get conversationsCreated() {
          return conversationsCreated;
        },
        close: () => new Promise((r) => server.close(() => r())),
      }),
    );
  });
}
