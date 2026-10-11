-- Migration 007: Connect Desk becomes the downstream owner for inbound messages.
-- Keep legacy numeric columns during the compatibility window; new deliveries
-- use opaque Desk identifiers and an explicit durable completion timestamp.

ALTER TABLE inbound_processed
  ADD COLUMN IF NOT EXISTS downstream_message_id VARCHAR(128),
  ADD COLUMN IF NOT EXISTS downstream_conversation_id VARCHAR(128),
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_inbound_processed_delivered
  ON inbound_processed (delivered_at)
  WHERE delivered_at IS NOT NULL;
