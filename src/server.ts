import Fastify from 'fastify';
import formBody from '@fastify/formbody';
import cors from '@fastify/cors';
import { config, getInstanceInboxMap } from './config';
import { webhookRoutes } from './routes/webhook.routes';
import { observabilityRoutes } from './routes/observability.routes';
import { ensureSchema } from './services/pg';

const server = Fastify({
    logger: {
        level: config.logLevel,
        transport: { target: 'pino-pretty' }
    }
});

server.register(formBody);
server.register(cors);

// Observability (Health, Ready) - No prefix typically, or /ops
server.register(observabilityRoutes);

// Webhooks - Prefix /webhooks
server.register(webhookRoutes, { prefix: '/webhooks' });

const start = async () => {
    try {
        console.log('[STARTUP] Initializing Evowoot Gateway...');

        // 1. Ensure DB Schema
        await ensureSchema();

        // 2. Validate Config
        const map = getInstanceInboxMap();
        const mapKeys = Object.keys(map);
        if (mapKeys.length === 0) {
            server.log.warn('⚠️ No INBOX MAPPING found (INSTANCE_INBOX_MAP_JSON). Inbound messages might fail.');
        } else {
            server.log.info({ msg: 'Instance Map Loaded', count: mapKeys.length, instances: mapKeys });
        }

        // 3. Log Database Target (Sanitized)
        const dbUrl = config.databaseUrl;
        const sanitizedUrl = dbUrl.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@');
        server.log.info({ msg: 'Database Config', url: sanitizedUrl });

        // 4. Start Server
        await server.listen({ port: config.apiPort, host: '0.0.0.0' });
        server.log.info(`🚀 Server running on port ${config.apiPort}`);

    } catch (err) {
        server.log.error(err);
        process.exit(1);
    }
};

start();
