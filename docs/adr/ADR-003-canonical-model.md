# ADR-003 — Canonical message/event model

- Status: accepted. Date: 2026-09-11.
- Context: Evolution payloads were navigated directly in processors; every new
  message shape risked crashes and scattered conditionals.
- Decision: `EvolutionApiNormalizer` → versioned `CanonicalMessage`/`EventEnvelope`
  (12-type union incl. `unknown`/`unsupported`); core works on canonical types only,
  raw retained for forensics. State machines (`MessageState`, `MediaState`) are explicit.
- Consequences: unknown provider fields are typed and audited, never fatal;
  contract tests pin the mapping; future providers reuse the same core.
