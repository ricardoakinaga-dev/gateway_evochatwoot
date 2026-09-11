-- Migration 006: outbound intent crash-window closure (§9-§11).
-- Adds explicit in-flight states so a crash around the provider send is
-- representable, reconcilable, and never silently retried.
-- Expected schema version after this file: 6.

-- Widen the status check to the full §22 outbound intent state machine:
--   pending → claimed → sending → provider_accepted → sent
--   pending/claimed/sending/provider_accepted → failed (pre-send or provider-rejected only)
--   sending/provider_accepted → uncertain (ambiguous post-send crash)
ALTER TABLE outbound_intents DROP CONSTRAINT IF EXISTS chk_outbound_intent_status;
ALTER TABLE outbound_intents ADD CONSTRAINT chk_outbound_intent_status CHECK (
  status IN ('pending', 'claimed', 'sending', 'provider_accepted', 'sent', 'failed', 'uncertain', 'deadletter')
);

-- When the provider accepted the send (for post-crash finalization).
ALTER TABLE outbound_intents ADD COLUMN IF NOT EXISTS provider_accepted_at TIMESTAMPTZ;

-- Human-readable reason for uncertain classification (operator runbook input).
ALTER TABLE outbound_intents ADD COLUMN IF NOT EXISTS uncertain_reason TEXT;

-- Reconciler scans by (status, updated_at).
CREATE INDEX IF NOT EXISTS idx_outbound_intents_status_updated ON outbound_intents (status, updated_at);
