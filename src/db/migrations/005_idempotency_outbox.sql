-- Migration 005: persistent idempotency + outbound intents + status history.
-- Expected schema version after this file: 5.

-- Outbound intents: created BEFORE any provider send; worker claims exactly once.
CREATE TABLE IF NOT EXISTS outbound_intents (
  intent_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  provider VARCHAR(64) NOT NULL DEFAULT 'evolution-api',
  provider_instance_id VARCHAR(128) NOT NULL,
  to_remote_jid VARCHAR(255) NOT NULL,
  kind VARCHAR(32) NOT NULL DEFAULT 'text',
  payload_hash VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  provider_message_id VARCHAR(255),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error JSONB,
  claimed_by VARCHAR(128),
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_outbound_intent_status CHECK (
    status IN ('pending', 'claimed', 'sent', 'failed', 'deadletter')
  )
);
CREATE INDEX IF NOT EXISTS idx_outbound_intents_status ON outbound_intents (status, created_at);

-- Inbound processed ledger: persistent duplicate suppression for side effects.
CREATE TABLE IF NOT EXISTS inbound_processed (
  provider VARCHAR(64) NOT NULL,
  provider_instance_id VARCHAR(128) NOT NULL,
  provider_message_id VARCHAR(255) NOT NULL,
  chatwoot_message_id INTEGER,
  conversation_id INTEGER,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider, provider_instance_id, provider_message_id)
);

-- Generic persistent idempotency keys (receipt/media/replay guards).
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key VARCHAR(128) PRIMARY KEY,
  owner VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_keys (expires_at);

-- Conversation lifecycle events (explicit open/close/delete tracking).
CREATE TABLE IF NOT EXISTS conversation_lifecycle (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(64) NOT NULL DEFAULT 'evolution-api',
  provider_instance_id VARCHAR(128) NOT NULL,
  conversation_id INTEGER NOT NULL,
  event VARCHAR(32) NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_conv_lifecycle_event CHECK (event IN ('opened', 'closed', 'deleted', 'reopened'))
);
CREATE INDEX IF NOT EXISTS idx_conv_lifecycle_conv ON conversation_lifecycle (conversation_id, recorded_at DESC);
