# Contributing

Thank you for considering a contribution to NEXUS.

## Before opening a pull request

1. Open an issue for significant features or behavior changes so the intended scope can be discussed.
2. Keep changes focused and explain the user-visible impact.
3. Never commit API keys, `.env` files, database dumps, personal data, or production logs.
4. For schema changes, generate and review Drizzle migrations and include them in the pull request.
5. Update documentation when environment variables, API behavior, setup steps, or security assumptions change.

## Local checks

```bash
npm install
npm run typecheck
npm run lint
npm run build
```

A PostgreSQL instance and `DATABASE_URL` are required for runtime checks. Add tests for new behavior where practical; the project does not yet have a dedicated automated unit/integration test suite.

## Pull requests

- Describe the problem and solution.
- List the checks you ran and their results.
- Include screenshots for visible UI changes.
- Call out migration, security, data-retention, and configuration impacts.
- State clearly when a check could not be run.

By submitting a contribution, you agree that it is offered under the project's Apache License, Version 2.0, unless a separate written agreement says otherwise.
