# Contributing to FieldFence

Thank you for your interest in FieldFence.

## Before Making Changes

1. Read [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
2. **Do not modify** any file under `packages/engine/frozen/` (Revision 2.3.5 is SHA-256 verified and immutable).
3. Avoid adding dependencies unless strictly necessary and clearly justified.
4. Keep changes minimal, focused, and covered by automated tests.

## Local Workflow

```bash
npm ci
npm run verify
```

All PRs should pass:
- Frozen-engine SHA-256 check
- Secrets scan
- Lockfile integrity check (`npm run check:lock`)
- TypeScript typecheck across all workspaces (`npm run typecheck`)
- Unit, integration, and E2E tests
- Production build (`npm run build`)

## Security & Scope

- Never commit `.env` files, SQLite databases, tokens, passwords, or raw sensitive response bodies.
- For security bugs, follow [SECURITY.md](SECURITY.md) rather than opening a public issue.
- Clearly distinguish real executed behavior from simulated demo steps in code, tests, and docs.
