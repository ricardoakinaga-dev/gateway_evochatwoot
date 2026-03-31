import { FastifyInstance } from 'fastify';
import { query } from '../services/pg';
import { DedupeService } from '../services/dedupe.service';
import { StatsService } from '../services/stats.service';
import { DITService } from '../services/dlq.service';
import { getInstanceInboxMap, config } from '../config';

export async function observabilityRoutes(fastify: FastifyInstance) {

    // GET /health
    fastify.get('/health', async (req, reply) => {
        const start = Date.now();
        let dbStatus = false;
        let redisStatus = false;

        try {
            await query('SELECT 1');
            dbStatus = true;
        } catch (e) { }

        try {
            await DedupeService.isDuplicate('healthcheck');
            redisStatus = true;
        } catch (e) { }

        const ok = dbStatus && redisStatus;
        const status = ok ? 200 : 503;

        return reply.status(status).send({
            status: ok ? 'ok' : 'degraded',
            postgres: { ok: dbStatus },
            redis: { ok: redisStatus },
            time_utc: new Date().toISOString()
        });
    });

    // GET /ready
    fastify.get('/ready', async (req, reply) => {
        // 1. Check Health
        try {
            await query('SELECT 1 FROM raw_events LIMIT 1');
            await DedupeService.isDuplicate('healthcheck');
        } catch (e) {
            req.log.error(e, 'Readiness failed');
            return reply.status(503).send({ ready: false, reason: 'dependencies_down' });
        }

        // 2. Check Config
        const map = getInstanceInboxMap();
        const mapLoaded = Object.keys(map).length > 0;

        // In strict mode, maybe fail if no map? For MVP warning is fine.

        return reply.send({
            ready: true,
            config: {
                instance_map_loaded: mapLoaded,
                entry_count: Object.keys(map).length,
                features: {
                    dlq: config.dlqEnabled,
                    dedupe: true
                }
            }
        });
    });

    // GET /stats
    fastify.get('/stats', async (req, reply) => {
        const query = req.query as any;
        const window = query.window ? parseInt(query.window) : 24;

        const stats = await StatsService.getOverview(window);
        return reply.send(stats);
    });

    // GET /dlq
    fastify.get('/dlq', async (req, reply) => {
        const q = req.query as any;
        const limit = q.limit ? Math.min(parseInt(q.limit), 200) : 50;
        const offset = q.offset ? parseInt(q.offset) : 0;

        const items = await DITService.listItems(limit, offset);
        return reply.send({ items, count: items.length });
    });

    // POST /dlq/replay
    fastify.post('/dlq/replay', async (req, reply) => {
        const body = req.body as any;
        if (!body.id) {
            return reply.status(400).send({ error: 'Missing id' });
        }

        const result = await DITService.replay(body.id, body.mode, body.force, body.note);
        return reply.send(result);
    });
}
