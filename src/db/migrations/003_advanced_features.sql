-- Up Migration

-- FEATURE: MEDIA
CREATE TABLE IF NOT EXISTS media_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    instance VARCHAR(100) NOT NULL,
    message_id VARCHAR(255) NOT NULL,
    conversation_id INTEGER,
    remote_jid VARCHAR(255),
    mimetype VARCHAR(100),
    filename VARCHAR(255),
    size_bytes BIGINT,
    sha256 VARCHAR(64),
    storage_driver VARCHAR(50) DEFAULT 'filesystem',
    storage_path_or_url TEXT,
    chatwoot_attachment_id INTEGER,
    status VARCHAR(50) DEFAULT 'pending', -- pending, downloaded, stored, attached, failed
    attempts INT DEFAULT 0,
    last_error JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_dedupe ON media_assets(instance, message_id, sha256);

-- FEATURE: RECEIPTS
CREATE TABLE IF NOT EXISTS message_status_updates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    instance VARCHAR(100) NOT NULL,
    message_id VARCHAR(255) NOT NULL,
    direction VARCHAR(20) NOT NULL, -- inbound, outbound
    status VARCHAR(50) NOT NULL, -- sent, delivered, read, failed
    status_at TIMESTAMP WITH TIME ZONE NOT NULL,
    provider_error JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_receipts_msg ON message_status_updates(message_id);

-- FEATURE: MONITOR
CREATE TABLE IF NOT EXISTS instance_health (
    instance VARCHAR(100) PRIMARY KEY,
    last_state VARCHAR(50), -- online, offline, qr, etc
    last_state_at TIMESTAMP WITH TIME ZONE,
    last_ok_at TIMESTAMP WITH TIME ZONE,
    last_error JSONB,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS instance_state_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    instance VARCHAR(100) NOT NULL,
    prev_state VARCHAR(50),
    new_state VARCHAR(50),
    changed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    reason VARCHAR(255)
);

-- Down Migration
-- DROP TABLE instance_state_events;
-- DROP TABLE instance_health;
-- DROP TABLE message_status_updates;
-- DROP TABLE media_assets;
