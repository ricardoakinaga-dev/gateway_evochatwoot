/**
 * Operations surface.
 *  /health  — liveness only (no downstream deps; safe for orchestrators, minimal info).
 *  /ready   — readiness (DB + Redis + schema + config + storage); internal detail, no secrets.
 *  /metrics — Prometheus exposition; ops-reader+.
 *  /stats   — windowed overview; ops-reader+.
 *  /dlq     — dead-letter list (diagnostic summary, NO raw payloads); operator+.
 *  /dlq/replay — controlled replay; operator (admin when force=true).
 */
import type { FastifyInstance } from 'fastify';
import { query, getAppliedSchemaVersion } from '../services/pg';
import { StatsService } from '../services/stats.service';
import { DITService } from '../services/dlq.service';
import { getValidatedMapping } from '../services/instance-map.service';
import { pingRedis, redisConnectionState } from '../services/queue.service';
import { config, getOpsTokenRoles } from '../config';
import { authenticateOpsToken, roleSatisfies, type Role } from '../security/auth';
import { RateLimiter, clientIp } from '../security/rate-limit';
import { dlqReplaySchema, paginationSchema } from '../validation/schemas';
import { renderMetrics } from '../infrastructure/metrics';
import { accessSync, constants } from 'fs';

const BOOT_TIME = Date.now();
export const GATEWAY_VERSION = '2.0.0';

const adminLimiter = new RateLimiter({
  max: config.rateLimitAdminMax,
  windowMs: config.rateLimitAdminWindowMs,
});

function headersOf(req: { headers: unknown }): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = {};
  for (const [k, v] of Object.entries((req.headers ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'string' || Array.isArray(v)) out[k.toLowerCase()] = v as string | string[];
  }
  return out;
}

function requireRole(
  req: { headers: unknown; ip: string },
  need: Role,
): { ok: boolean; role?: Role; actor?: string; status?: number; body?: unknown } {
  const roles = getOpsTokenRoles();
  if (Object.keys(roles).length === 0) {
    return {
      ok: false,
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'Operations auth not configured' } },
    };
  }
  const role = authenticateOpsToken(headersOf(req), roles);
  if (!role || !roleSatisfies(role, need)) {
    return {
      ok: false,
      status: role ? 403 : 401,
      body: {
        error: { code: role ? 'FORBIDDEN' : 'AUTH_ERROR', message: role ? 'Insufficient role' : 'Unauthorized' },
      },
    };
  }
  return { ok: true, role, actor: `ops:${role}` };
}

export async function observabilityRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get('/health', async (_req, reply) => {
    return reply.send({
      status: 'ok',
      version: GATEWAY_VERSION,
      uptime_s: Math.floor((Date.now() - BOOT_TIME) / 1000),
      time_utc: new Date().toISOString(),
    });
  });

  fastify.get('/ready', async (req, reply) => {
    // §12/§13: readiness = able to durably accept work. Postgres (durable
    // truth) + Redis (BullMQ transport) are BOTH mandatory; a fail-open Redis
    // helper must never back this check — direct PING with bounded timeout.
    // External providers (Evolution/Chatwoot) are intentionally NOT checked:
    // their outages are retried, never readiness failures (no restart storms).
    const checks: Record<string, boolean> = {};
    const reasons: string[] = [];
    try {
      await query('SELECT 1');
      checks.postgres = true;
    } catch {
      checks.postgres = false;
      reasons.push('postgres_unreachable');
    }
    const ping = await pingRedis(3000);
    checks.redis = ping.ok;
    if (!ping.ok) reasons.push(`redis_unreachable:${ping.error ?? 'unknown'}`);
    try {
      const applied = await getAppliedSchemaVersion();
      checks.schema = applied >= config.expectedSchemaVersion;
      if (!checks.schema) reasons.push(`schema_${applied}_lt_${config.expectedSchemaVersion}`);
    } catch {
      checks.schema = false;
      reasons.push('schema_unknown');
    }
    const { map, warnings } = getValidatedMapping();
    checks.instance_map = Object.keys(map).length > 0;
    if (!checks.instance_map) reasons.push('instance_map_empty');
    // §14: media storage gates readiness when media is a declared capability.
    try {
      accessSync(config.mediaStoragePath || '/tmp', constants.R_OK | constants.W_OK);
      checks.storage = true;
    } catch {
      checks.storage = false;
      if (config.featureMedia) reasons.push('media_storage_not_writable');
    }
    void warnings;
    req.log.info({ checks, redisConnection: redisConnectionState(), reasons }, 'readiness probe');
    const ready =
      checks.postgres === true &&
      checks.redis === true &&
      checks.schema === true &&
      checks.instance_map === true &&
      (config.featureMedia ? checks.storage === true : true);
    return reply.status(ready ? 200 : 503).send({ ready, checks, reasons, time_utc: new Date().toISOString() });
  });

  interface AdminReply {
    status: (c: number) => { send: (b: unknown) => unknown };
    send: (b: unknown) => unknown;
    header: (k: string, v: string) => AdminReply;
  }
  interface AdminReq {
    headers: unknown;
    ip: string;
    query?: unknown;
    body?: unknown;
  }

  const checkAdmin = async (
    req: AdminReq,
    reply: AdminReply,
    need: Role,
  ): Promise<{ role: Role; actor: string } | null> => {
    const fwd = (req.headers as Record<string, unknown> | undefined)?.['x-forwarded-for'];
    const ip = clientIp(fwd, req.ip, config.trustProxy);
    if (!adminLimiter.allow(`${need}:${ip}`)) {
      reply.status(429).send({ error: { code: 'RATE_LIMITED', message: 'slow down' } });
      return null;
    }
    const auth = requireRole(req, need);
    if (!auth.ok) {
      reply.status(auth.status ?? 403).send(auth.body);
      return null;
    }
    return { role: auth.role as Role, actor: auth.actor as string };
  };

  fastify.get('/metrics', async (req, reply) => {
    const auth = await checkAdmin(req as unknown as AdminReq, reply as unknown as AdminReply, 'ops-reader');
    if (!auth) return;
    return (reply as unknown as AdminReply).header('content-type', 'text/plain; version=0.0.4').send(renderMetrics());
  });

  fastify.get('/stats', async (req, reply) => {
    const auth = await checkAdmin(req as unknown as AdminReq, reply as unknown as AdminReply, 'ops-reader');
    if (!auth) return;
    const queryParams = ((req as unknown as AdminReq).query ?? {}) as Record<string, unknown>;
    const window =
      queryParams['window'] !== undefined
        ? Math.min(Math.max(parseInt(String(queryParams['window']), 10) || 24, 1), 168)
        : 24;
    const stats = await StatsService.getOverview(window);
    return reply.send(stats);
  });

  fastify.get('/dlq', async (req, reply) => {
    const auth = await checkAdmin(req as unknown as AdminReq, reply as unknown as AdminReply, 'operator');
    if (!auth) return;
    const parsed = paginationSchema.safeParse((req as unknown as AdminReq).query);
    const { limit, offset } = parsed.success ? parsed.data : { limit: 50, offset: 0 };
    const items = await DITService.listItems(limit, offset);
    const total = await DITService.count();
    return reply.send({ items, count: items.length, total_deadletter: total });
  });

  fastify.post('/dlq/replay', async (req, reply) => {
    const parsed = dlqReplaySchema.safeParse((req as unknown as AdminReq).body);
    if (!parsed.success) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Invalid replay request' } });
    }
    const { id, mode, force, note } = parsed.data;
    // force=true requires admin; normal replay requires operator.
    const auth = await checkAdmin(
      req as unknown as AdminReq,
      reply as unknown as AdminReply,
      force ? 'admin' : 'operator',
    );
    if (!auth) return;
    if (!note || note.trim().length < 3) {
      return reply
        .status(400)
        .send({ error: { code: 'VALIDATION_ERROR', message: 'A justification note (min 3 chars) is required' } });
    }
    const result = await DITService.replay(id, mode, force, note, auth.actor);
    const status = (result['status'] as string) === 'not_found' ? 404 : 200;
    return reply.status(status).send(result);
  });
}
