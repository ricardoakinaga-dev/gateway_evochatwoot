/**
 * API entrypoint: strict startup validation, security headers, bounded body,
 * graceful SIGTERM/SIGINT shutdown. Migrations are authoritative — the server
 * verifies schema version and refuses to boot when behind.
 */
import Fastify, { type FastifyBaseLogger } from 'fastify';
import formBody from '@fastify/formbody';
import { config } from './config';
import { webhookRoutes } from './routes/webhook.routes';
import { observabilityRoutes } from './routes/observability.routes';
import { verifySchemaVersion, closePool } from './services/pg';
import { getValidatedMapping } from './services/instance-map.service';
import { closeQueues } from './services/queue.service';
import { closeDedupe } from './services/dedupe.service';
import { logger } from './services/logger.service';
import { sanitizeUrlForLog } from './security/redaction';

const server = Fastify({
  logger: logger as unknown as FastifyBaseLogger,
  bodyLimit: config.bodyLimitBytes,
  genReqId: () => `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  trustProxy: config.trustProxy,
});

server.register(formBody);

// Baseline security headers (server-to-server API; no CORS by default).
server.addHook('onSend', async (_req, reply) => {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'no-referrer');
  reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
});

server.setErrorHandler((error, request, reply) => {
  const code = (error as { statusCode?: number }).statusCode ?? 500;
  if (code === 413) {
    return reply
      .status(413)
      .send({ error: { code: 'VALIDATION_ERROR', message: 'Body too large', correlation_id: request.id } });
  }
  if (code === 400) {
    return reply
      .status(400)
      .send({ error: { code: 'VALIDATION_ERROR', message: 'Bad request', correlation_id: request.id } });
  }
  request.log.error({ err: error }, 'unhandled request error');
  return reply
    .status(500)
    .send({ error: { code: 'INTERNAL_ERROR', message: 'Internal error', correlation_id: request.id } });
});

server.register(observabilityRoutes);
server.register(webhookRoutes, { prefix: '/webhooks' });

let shuttingDown = false;

async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutdown started');
  const force = setTimeout(() => {
    logger.error('shutdown timed out; forcing exit');
    process.exit(1);
  }, 15_000);
  force.unref();
  try {
    await server.close();
    await closeQueues();
    closeDedupe();
    await closePool();
    logger.info('shutdown complete');
    process.exit(0);
  } catch (e) {
    logger.error({ err: e }, 'shutdown error');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));

const start = async (): Promise<void> => {
  try {
    logger.info('gateway API starting');

    // 1. Schema authority check (fail fast — no runtime DDL).
    await verifySchemaVersion();

    // 2. Instance map validation.
    const { map, warnings } = getValidatedMapping();
    const keys = Object.keys(map);
    if (keys.length === 0) {
      logger.warn('no inbox mapping configured; inbound will be ignored until mapped');
    } else {
      logger.info({ count: keys.length, instances: keys }, 'instance map loaded');
    }
    for (const w of warnings) logger.warn({ warning: w }, 'instance map warning');

    // 3. Sanitized boot log (never secrets).
    logger.info({ url: sanitizeUrlForLog(config.databaseUrl) }, 'database configured');

    await server.listen({ port: config.apiPort, host: '0.0.0.0' });
    logger.info(`API listening on ${config.apiPort}`);
  } catch (err) {
    logger.error({ err }, 'startup failed');
    process.exit(1);
  }
};

void start();

export { server };
