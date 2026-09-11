# ADR-001 — Evolution API as the initial (only) provider

- Status: accepted. Date: 2026-09-11.
- Context: business operates WhatsApp via Evolution API today; no Evolution Go
  credentials, no Cloud API app, no validated need for multi-transport.
- Decision: implement and operate Evolution API exclusively; abstract it behind
  `WhatsAppProvider` so replacement never requires core rewrites.
- Consequences: all provider quirks (base64 media endpoint, apikey auth, webhook
  shapes) are quarantined in `src/providers/evolution-api/`. No failover logic ships.
