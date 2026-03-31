-- Up Migration

CREATE TABLE IF NOT EXISTS raw_events (
    raw_event_id UUID PRIMARY KEY,
    received_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    provider VARCHAR(50) NOT NULL,
    event_type VARCHAR(50) NOT NULL,
    instance VARCHAR(100),
    message_id VARCHAR(255),
    remote_jid VARCHAR(255),
    payload_raw JSONB,
    correlation_id UUID,
    status VARCHAR(50) NOT NULL, -- received, duplicate, enqueued, processed, failed, ignored
    attempts INT DEFAULT 0,
    last_error JSONB,
    processed_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE IF NOT EXISTS conversation_mappings (
    conversation_id INTEGER PRIMARY KEY,
    account_id INTEGER,
    inbox_id INTEGER,
    instance VARCHAR(100),
    remote_jid VARCHAR(255),
    contact_id INTEGER,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS message_mappings (
    message_id VARCHAR(255) PRIMARY KEY, -- WhatsApp messageId
    chatwoot_message_id INTEGER,
    conversation_id INTEGER,
    instance VARCHAR(100),
    direction VARCHAR(20), -- inbound, outbound
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS message_out_mappings (
    id UUID PRIMARY KEY,
    conversation_id INTEGER,
    chatwoot_message_id INTEGER,
    instance VARCHAR(100),
    remote_jid VARCHAR(255),
    evolution_message_id VARCHAR(255),
    status VARCHAR(50), -- sent, failed
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dlq_events (
    dlq_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    raw_event_id UUID REFERENCES raw_events(raw_event_id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    reason VARCHAR(255)
);

CREATE INDEX IF NOT EXISTS idx_raw_events_correlation ON raw_events(correlation_id);
CREATE INDEX IF NOT EXISTS idx_raw_events_status ON raw_events(status);
CREATE INDEX IF NOT EXISTS idx_conv_map_remote ON conversation_mappings(remote_jid, instance);
CREATE INDEX IF NOT EXISTS idx_msg_map_chatwoot ON message_mappings(chatwoot_message_id);

-- Down Migration (Commented out for safety)
-- DROP TABLE dlq_events;
-- DROP TABLE message_out_mappings;
-- DROP TABLE message_mappings;
-- DROP TABLE conversation_mappings;
-- DROP TABLE raw_events;
