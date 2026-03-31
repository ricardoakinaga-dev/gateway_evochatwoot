# CVG Gateway (Message Gateway) - Stage 1: Specification

This repository contains the **Stage 1** deliverables for the Centro Veterinário Guarapiranga (CVG) Message Gateway.
The goal of this stage is to provide a closed specification, standardized contracts, and a Definition of Done (DoD) for the gateway, which will serve as the core messaging hub connecting EvolutionAPI (WhatsApp) and Chatwoot.

**Note:** This stage DOES NOT include any implementation code, container configurations, or EasyPanel setups. It is strictly documentation and specifications.

## Repository Structure

```
├── contracts/          # JSON Schemas and Examples for events
│   ├── wa_inbound/     # WhatsApp Inbound messages (Evolution -> Gateway)
│   ├── cw_outbound/    # Chatwoot Outbound messages (Chatwoot -> Gateway)
│   ├── wa_receipt/     # Message delivery receipts (Evolution -> Gateway)
│   └── instance_status/# Instance status events (Evolution -> Gateway)
├── docs/               # Core documentation files
│   ├── 01_scope.md
│   ├── 02_dod.md
│   ├── 03_event_flow_overview.md
│   ├── 04_idempotency_and_dedupe.md
│   ├── 05_error_model_and_dlq.md
│   ├── 06_observability_logging.md
│   ├── 07_security_webhooks.md
│   └── 08_instance_inbox_mapping.md
└── specs/              # Auxiliary specifications and terminology
    ├── glossary.md
    └── contract_versioning.md
```

## How to Read This Documentation

1. Start with `docs/01_scope.md` to understand the boundaries of the system.
2. Review `docs/03_event_flow_overview.md` to visualize how data flows between systems.
3. Check `specs/glossary.md` for consistent terminology.
4. Explore `contracts/` to see the JSON structures that will be used.
5. Refer to specific docs (Dedup, Error Model, etc.) for detailed business logic rules.

## Validation

The JSON schemas provided in `contracts/` are drafted using JSON Schema Draft 2020-12 and should be used to validate the `example.json` files in their respective directories.
