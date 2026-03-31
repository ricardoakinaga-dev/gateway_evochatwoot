-- Up Migration

-- Start Stage 5 Schema Changes

CREATE TABLE IF NOT EXISTS replay_audit (
    replay_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dlq_id UUID, -- Reference to DLQ item if applicable
    raw_event_id UUID NOT NULL,
    actor VARCHAR(100) DEFAULT 'system',
    note TEXT,
    force BOOLEAN DEFAULT FALSE,
    result VARCHAR(50), -- requeued, processed, skipped, failed
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Indexes for observability
CREATE INDEX IF NOT EXISTS idx_raw_events_created_at ON raw_events(received_at);
CREATE INDEX IF NOT EXISTS idx_raw_events_provider ON raw_events(provider);
CREATE INDEX IF NOT EXISTS idx_dlq_events_created_at ON dlq_events(created_at);

-- Add missing columns to DLQ events if not exists (from initial schema check)
-- Ensuring DLQ events has all needed fields for standalone display
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS event_type VARCHAR(50);
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'deadletter'; -- deadletter, replayed, resolved
-- Last Error is usually in raw_events, but safe to cache here for list performance
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS last_error_summary JSONB;

-- Down Migration
-- DROP TABLE replay_audit;
