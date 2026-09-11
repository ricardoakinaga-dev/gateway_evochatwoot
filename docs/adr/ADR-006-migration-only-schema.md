# ADR-006 — Migration-only schema management

- Status: accepted. Date: 2026-09-11.
- Context: `ensureSchema()` DDL at boot diverged from migrations 001–003, so the
  schema depended on boot path (drift: media_assets shape, missing audit columns…).
- Decision: ordered, versioned, transactional forward migrations are the sole
  authority (`src/db/migrations/`, `schema_migrations` ledger, `npm run migrate`);
  runtime DDL is disabled (`ALLOW_RUNTIME_DDL` dev-only escape hatch, refused in prod);
  API/workers `verifySchemaVersion()` and fail fast.
- Consequences: historical migrations are never edited destructively; drift is fixed
  by additive corrective migrations (004/005). Fresh + upgrade paths are tested.
