# Publishing NEXUS to GitHub

The prepared folder is ready to initialize as a Git repository. The remote repository itself has not been created from this workspace.

## Suggested repository settings

- Name: `nexus-ai-agent`
- Description: `Arabic-first AI agent control plane with PostgreSQL memory, Groq model routing, tool orchestration, audit trails, and security diagnostics.`
- License: Apache-2.0
- Suggested topics: `ai-agent`, `agent-orchestration`, `nextjs`, `typescript`, `postgresql`, `drizzle-orm`, `groq`, `llm`, `arabic`, `rtl`, `llm-security`
- Default branch: `main`

## Before the first push

1. Review the license ownership checklist in `docs/RELEASE_CHECKLIST.md`.
2. Copy `.env.example` to `.env` only for local development. Confirm `.env` is ignored and never staged.
3. Run `npm install` on a machine with npm registry access and commit the resulting `package-lock.json`. The provided archive did not include one, so the current CI workflow temporarily uses `npm install`; switch CI to `npm ci` after the lockfile is committed.
4. Review the CI run after the first push. Resolve lint, type-check, and build failures before tagging a release.

## Initialize and publish with Git

From the project root:

```bash
git init -b main
git add .
git status --short
git commit -m "chore: prepare NEXUS for open-source release"
```

Use `git status` to confirm that `.env`, database dumps, `node_modules`, `.next`, and other local artifacts are not staged.

## Create the remote with GitHub CLI

After installing and authenticating the GitHub CLI (`gh auth login`), choose one:

Public repository:

```bash
gh repo create nexus-ai-agent --public --source=. --remote=origin --push
```

Private repository:

```bash
gh repo create nexus-ai-agent --private --source=. --remote=origin --push
```

Alternatively, create an empty repository in GitHub's web interface, then add its URL as `origin` and push `main`.

## After publishing

- Confirm the README, LICENSE detection, and About description display correctly.
- Enable private vulnerability reporting if available for the repository.
- Keep Dependabot alerts and security updates enabled.
- Protect `main` and require CI checks before merging.
- Add an appropriate CODEOWNERS file after the maintainers are known.
- Do not publish production `.env` files, secrets, database backups, real user data, or unreviewed operational logs.
