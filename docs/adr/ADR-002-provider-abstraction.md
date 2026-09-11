# ADR-002 — Provider abstraction with single-provider runtime

- Status: accepted. Date: 2026-09-11.
- Context: premature multi-provider failover is unsafe (session/ID/pairing
  semantics), but hard-coding Evolution shapes across processors blocks the future.
- Decision: `WhatsAppProvider` contract + `EvolutionApiProvider` + explicit
  `ProviderRouter` (default route, no failover). Processors depend only on the contract.
- Consequences: adding a transport = new provider + normalizer + fixtures
  (see provider extension guide). Router selection stays explicit and testable.
