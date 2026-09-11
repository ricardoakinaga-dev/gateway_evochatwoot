# Contributing

## Principles

- Repository truth first: inspect before assuming; preserve working behavior/contracts.
- Small, commit-friendly vertical slices; each change keeps `build + tests` green.
- Never weaken tests, thresholds, or security controls to manufacture success.
- No `process.env` outside `src/config.ts`. No direct provider imports in processors
  (use `ProviderRouter`). No raw Evolution payload navigation outside the normalizer.
- Migrations are additive and forward-only. Never edit a shipped migration; add a new one.

## Workflow

```bash
npm ci
docker compose up -d postgres redis
npm run migrate
npm run dev:api      # terminal 1
npm run dev:worker   # terminal 2
npm test             # before every push
```

## Quality gates (all must pass)

```bash
npm run format && npm run lint && npm run typecheck && npm test && npm run build
```

## Tests

- Pure-logic tests under `tests/unit|contract|security|migration` run with
  `node -r ts-node/register --test` (no live infra needed).
- Integration tests requiring Postgres/Redis must use disposable containers and
  clean up after themselves; mark external-credential gates NOT VERIFIED when skipped.

## Security rules for contributors

- No secrets in code, fixtures, or logs. Fixtures use obviously-fake values.
- New endpoints default to authenticated; public surfaces need explicit justification.
- PII (phone/content) never in logs — use `maskPhone`/`maskJid`.
- Run `npm audit --audit-level=critical` before release PRs.
