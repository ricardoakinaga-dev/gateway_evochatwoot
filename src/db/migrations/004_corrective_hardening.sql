-- Migration 004: corrective hardening (additive, forward-only).
-- Fixes drift between migrations 001-003 and runtime ensureSchema() DDL,
-- and strengthens integrity for provider-aware identity.
-- Expected schema version after this file: 4.

-- 0. Ledger (created here if 001-003 were applied without it; runner uses it going forward)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. raw_events: columns referenced by application code but missing from 001
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- provider-aware identity columns (new writes populate these; legacy message_id kept)
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS provider_instance_id VARCHAR(128);
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS provider_message_id VARCHAR(255);
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS direction VARCHAR(16);
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS schema_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS dedupe_key VARCHAR(128);

DO $$ BEGIN
  ALTER TABLE raw_events ADD CONSTRAINT chk_raw_events_direction
    CHECK (direction IS NULL OR direction IN ('inbound', 'outbound'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_raw_events_provider_identity
  ON raw_events (provider, provider_instance_id, provider_message_id)
  WHERE provider_instance_id IS NOT NULL AND provider_message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_raw_events_dedupe ON raw_events (dedupe_key)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_raw_events_instance_msg ON raw_events (provider_instance_id, provider_message_id);

-- 2. conversation_mappings: provider-aware uniqueness (one active mapping per provider+instance+contact+inbox)
ALTER TABLE conversation_mappings ADD COLUMN IF NOT EXISTS provider VARCHAR(64) NOT NULL DEFAULT 'evolution-api';
ALTER TABLE conversation_mappings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS uq_conv_provider_instance_jid_inbox
  ON conversation_mappings (provider, instance, remote_jid, inbox_id);

-- 3. message_mappings: provider-aware uniqueness alongside legacy PK
ALTER TABLE message_mappings ADD COLUMN IF NOT EXISTS provider VARCHAR(64) NOT NULL DEFAULT 'evolution-api';
ALTER TABLE message_mappings ADD COLUMN IF NOT EXISTS provider_instance_id VARCHAR(128);
ALTER TABLE message_mappings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS uq_msg_provider_identity
  ON message_mappings (provider, provider_instance_id, message_id)
  WHERE provider_instance_id IS NOT NULL;

-- 4. dlq_events: lifecycle columns (older DBs may predate 002's ALTERs)
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS event_type VARCHAR(64);
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'deadletter';
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS last_error_summary JSONB;
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$ BEGIN
  ALTER TABLE dlq_events ADD CONSTRAINT chk_dlq_status
    CHECK (status IN ('deadletter', 'replayed', 'resolved'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_dlq_status_created ON dlq_events (status, created_at DESC);

-- 5. replay_audit: actor + reason hardening
ALTER TABLE replay_audit ADD COLUMN IF NOT EXISTS actor VARCHAR(128) NOT NULL DEFAULT 'system';
ALTER TABLE replay_audit ADD COLUMN IF NOT EXISTS reason TEXT;

-- 6. media_assets reconciliation (legacy DDL shape vs 003 shape)
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS storage_driver VARCHAR(50) NOT NULL DEFAULT 'filesystem';
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS last_error JSONB;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS provider VARCHAR(64) NOT NULL DEFAULT 'evolution-api';
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS direction VARCHAR(16) NOT NULL DEFAULT 'inbound';

-- 7. message_status_updates: monotonic support
ALTER TABLE message_status_updates ADD COLUMN IF NOT EXISTS provider VARCHAR(64) NOT NULL DEFAULT 'evolution-api';
ALTER TABLE message_status_updates ADD COLUMN IF NOT EXISTS canonical_status VARCHAR(32);
UPDATE message_status_updates SET canonical_status = lower(status) WHERE canonical_status IS NULL;
CREATE INDEX IF NOT EXISTS idx_receipts_instance_msg ON message_status_updates (instance, message_id, status_at DESC);
