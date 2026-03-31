import { Pool } from 'pg';
import { config } from '../config';

// Configuração da conexão com SSL adaptativo (necessário para deploy em nuvem)
const pool = new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes('localhost') ? false : { rejectUnauthorized: false }
});

export const query = (text: string, params?: any[]) => pool.query(text, params);

export const ensureSchema = async () => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Tabela de Conversas (Já existia)
        await client.query(`
            CREATE TABLE IF NOT EXISTS conversation_mappings (
                conversation_id INTEGER PRIMARY KEY,
                inbox_id INTEGER NOT NULL,
                instance VARCHAR(255) NOT NULL,
                remote_jid VARCHAR(255) NOT NULL,
                contact_id INTEGER,
                updated_at TIMESTAMP DEFAULT NOW()
            );
        `);

        // 2. Tabela de Mensagens (Já existia)
        await client.query(`
            CREATE TABLE IF NOT EXISTS message_mappings (
                message_id VARCHAR(255) PRIMARY KEY,
                chatwoot_message_id INTEGER NOT NULL,
                conversation_id INTEGER NOT NULL,
                instance VARCHAR(255) NOT NULL,
                direction VARCHAR(50) NOT NULL
            );
        `);

        // 3. (NOVO) Tabela de Mídia - A PEÇA QUE FALTAVA
        await client.query(`
            CREATE TABLE IF NOT EXISTS media_assets (
                id SERIAL PRIMARY KEY,
                instance VARCHAR(255) NOT NULL,
                message_id VARCHAR(255) NOT NULL,
                conversation_id INTEGER,
                remote_jid VARCHAR(255),
                mimetype VARCHAR(255),
                filename VARCHAR(255),
                size_bytes INTEGER,
                sha256 VARCHAR(255),
                storage_path_or_url TEXT,
                chatwoot_attachment_id INTEGER,
                status VARCHAR(50) DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT NOW(),
                -- Índice único para evitar duplicidade de processamento
                CONSTRAINT unique_media_entry UNIQUE(instance, message_id, sha256)
            );
        `);

        await client.query('COMMIT');
        console.log('[DB] Schema ensured successfully');
    } catch (e) {
        await client.query('ROLLBACK');
        console.error('[DB] Schema update failed:', e);
        throw e;
    } finally {
        client.release();
    }
};