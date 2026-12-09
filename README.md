# NEXUS — AI Agent Control Plane

NEXUS is an Arabic-first, right-to-left operator console for experimenting with and operating a stateful AI agent. It combines graph-based task orchestration, PostgreSQL-backed memory, Groq model access, tool execution, human approval checkpoints, audit records, and operational evaluation in one Next.js application.

> **Project maturity:** experimental / pre-release. The codebase contains useful agent and observability components, but it has not yet passed a complete dependency, security, and production deployment audit. Read [SECURITY.md](SECURITY.md), [docs/VERIFICATION.md](docs/VERIFICATION.md), and [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) before exposing an instance to a network.

## What it includes

- **Agent orchestration:** graph-driven execution with `auto`, `react`, `plan_execute`, `tot`, and `debate` modes; persisted runs; checkpoints; resume and branch operations; and server-sent event updates.
- **Model access:** Groq-compatible chat completions, configurable model selection, priority-aware least-recently-used Groq key rotation, model fallback, and per-key circuit-breaker state. The requested Qwen3.8 model remains the default, but Groq currently lists it as a Preview model; production deployments that require only Production-tier models should select GPT-OSS 120B or 20B instead. Live model calls require an enabled Groq key; the simulator is a separate development/testing path and is never substituted silently after a live-provider failure.
- **Memory and retrieval:** PostgreSQL storage for core, recall, archival, procedural, and summary memories; validity timestamps; a deterministic token/trigram-hash representation; BM25-like lexical matching; entity overlap; and recency-weighted retrieval. The built-in representation is **not** a learned embedding model and does not require `pgvector`.
- **Tool surface:** time lookup, memory recall, archival search, constrained calculator, metrics queries, artifact writing, memory writing, delegation, a restricted execution DSL, allow-listed HTTP retrieval, and audit export. `/api/tools` is an internal MCP-inspired manifest, not a wire-compatible MCP server; `/api/a2a/agent-card.json` is an unsigned discovery preview, not a complete A2A task implementation.
- **Safety and governance experiments:** input scanning, untrusted-content quarantine, tool-risk checks, approval gates, and an attack-test endpoint. These are heuristic application controls, not a formal security proof or a certification of CaMeL, FIDES, Progent, or any external framework.
- **Observability:** run metrics, token/cost estimates, audit-chain inspection, evaluation summaries, a quality-gate endpoint, model diagnostics, and a roadmap panel.
- **Operator UI:** Arabic interface with RTL layout and panels for the run console, context, tools, memory, security, audit, metrics, evaluation, roadmap, and configuration.

## Technology

- Next.js App Router 16
- React 19 and TypeScript
- PostgreSQL with Drizzle ORM / Drizzle Kit
- Tailwind CSS 4
- Groq API for live model requests

## Requirements

- Node.js **22.6 or newer** (Node.js 22 LTS is recommended; the built-in test command uses Node.js type stripping).
- npm.
- PostgreSQL 16 or a compatible PostgreSQL server.
- Docker Compose is optional and is used only to run a local PostgreSQL service.
- A Groq API key for live inference. Without it, use the simulator mode.

## Quick start

### 1. Get the source and configure the environment

```bash
git clone https://github.com/<YOUR-ACCOUNT>/nexus-ai-agent.git
cd nexus-ai-agent
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Edit `.env`. Set a real PostgreSQL `DATABASE_URL`. Generate a persistent encryption key with `npm run secrets:generate`, copy the printed `NEXUS_ENCRYPTION_KEY` into `.env`, and keep it in a secrets manager/backed-up secret store. Change the sample `APP_AUTH_PASSWORD` before using the console outside a disposable local environment. Add one or more Groq keys to enable live model calls.

### 2. Start PostgreSQL

With Docker Compose:

```bash
docker compose up -d db
```

The database port is bound to `127.0.0.1` only. The default values in `.env.example` are for local development; do not reuse them in production.

To use an existing PostgreSQL server, set `DATABASE_URL` to its connection string and skip Docker Compose.

### 3. Install packages and create the schema

```bash
npm install
npm run db:push
```

`db:push` is intended for local development and initial experimentation. For a controlled production workflow, generate migration files, review them, commit them, and apply them with `npm run db:migrate`:

```bash
npm run db:generate
# Review and commit the generated files in drizzle/migrations/
npm run db:migrate
```

### 4. Run the application

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). If `APP_AUTH_USER` and `APP_AUTH_PASSWORD` are set, the browser will request HTTP Basic credentials.

### 5. Production build

```bash
npm run check
npm run build
npm start
```

Set `NODE_ENV=production`, `DATABASE_URL`, `NEXUS_ENCRYPTION_KEY`, `APP_AUTH_USER`, and `APP_AUTH_PASSWORD` in the production environment. Production requests fail closed with HTTP 503 if the access credentials or a valid encryption key are missing or misconfigured.

## Environment variables

| Variable | Required | Purpose |
|---|---:|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string for the app and Drizzle Kit. |
| `DATABASE_POOL_MAX` | No | Maximum number of database pool connections; defaults to `10`. |
| `NEXUS_ENCRYPTION_KEY` | Before storing provider keys; mandatory in production | 32-byte AES-256-GCM key; generate with `npm run secrets:generate`. Must remain stable. |
| `GROQ_API_KEY` | No | Primary Groq key for live model calls. |
| `GROQ_API_KEYS` | No | Additional Groq keys separated by commas or whitespace. |
| `GROQ_API_KEY_1` … `GROQ_API_KEY_6` | No | Optional numbered Groq keys. |
| `APP_AUTH_USER` | Production | Username for the single-operator HTTP Basic gate. |
| `APP_AUTH_PASSWORD` | Production | Password for the single-operator HTTP Basic gate. Use a long, unique secret and HTTPS. |
| `POSTGRES_DB` | Docker only | Local PostgreSQL database name. |
| `POSTGRES_USER` | Docker only | Local PostgreSQL user. |
| `POSTGRES_PASSWORD` | Docker only | Local PostgreSQL password. |

Never commit `.env`, provider keys, database credentials, production credentials, or database dumps. Keep secrets out of `NEXT_PUBLIC_*` variables.

## Useful commands

| Command | Description |
|---|---|
| `npm run dev` | Start the local development server. |
| `npm run build` | Create the optimized Next.js build. |
| `npm start` | Serve the production build. |
| `npm run lint` | Run ESLint. |
| `npm run typecheck` | Run the TypeScript compiler without emitting files. |
| `npm run check` | Run type checking and linting. |
| `npm test` | Run built-in tests for key selection and credential encryption. |
| `npm run secrets:generate` | Print a new 32-byte encryption key; it does not edit `.env`. |
| `npm run db:push` | Push the schema directly to PostgreSQL (development only). |
| `npm run db:generate` | Generate Drizzle migration files. |
| `npm run db:migrate` | Apply committed Drizzle migrations. |

## API surface

All API routes are under `/api`:

| Area | Routes | Purpose |
|---|---|---|
| Agent runs | `/api/agent/runs`, `/api/agent/runs/[id]`, `/api/agent/runs/[id]/stream`, `/api/agent/runs/[id]/resume` | Start, inspect, stream, resume, and cancel runs. |
| Threads and branches | `/api/agent/threads`, `/api/agent/checkpoints/[id]/branch` | Inspect threads and branch from checkpoints. |
| Configuration | `/api/config`, `/api/keys`, `/api/keys/test`, `/api/models` | Update settings and manage/test model-provider keys. |
| Memory | `/api/memory`, `/api/memory/consolidate` | Retrieve, write, delete, and consolidate memory records. |
| Security | `/api/security`, `/api/security/attack` | Run defensive checks and attack simulations. |
| Observability | `/api/audit`, `/api/metrics`, `/api/evals`, `/api/quality-gate`, `/api/retention`, `/api/roadmap` | Audit, metrics, evaluation, retention, and roadmap operations. |
| Diagnostics and discovery | `/api/health`, `/api/diagnose`, `/api/tools`, `/api/a2a/agent-card.json` | Health, provider diagnostics, tool manifest, and agent card. |

The operator UI is the recommended entry point. API contracts are implemented in their corresponding `route.ts` files; they are not yet published as a separately versioned OpenAPI specification.

## Security notes — read before deployment

- **Access control:** a production HTTP Basic gate is included in `proxy.ts`. It protects the UI and API surface when `APP_AUTH_USER` and `APP_AUTH_PASSWORD` are configured. Basic authentication must be used only over HTTPS. For an internet-facing or multi-user service, put the app behind a managed identity-aware proxy/SSO solution and a WAF.
- **Single-operator design:** this codebase should be treated as a single-operator application. It is not a multi-tenant system and does not establish independent authenticated user identities or tenant isolation.
- **Provider keys:** provider credentials stored in PostgreSQL use AES-256-GCM envelope encryption. `NEXUS_ENCRYPTION_KEY` is required before saving or migrating database keys in any environment and must remain stable; production access is blocked without it. Legacy plaintext rows are upgraded at bootstrap when the key is supplied. Back up the encryption key securely; losing it makes stored credentials unrecoverable. Keep database access restricted and rotate credentials if exposure is suspected.
- **Rate limiting:** the in-process helper currently emits rate-limit metadata but does not reliably reject an over-limit request before route execution. It is not a security boundary. Enforce limits at a trusted reverse proxy/API gateway before public exposure.
- **Horizontal scaling:** Groq key leases prevent duplicate selection only within one Node.js process. Multiple replicas require a distributed lease/lock (for example, PostgreSQL advisory locks or Redis) before sharing one key pool.
- **Agent security:** prompt-injection scanners, risk labels, and policy checks are heuristic defenses. They can miss attacks and produce false positives. Do not give the agent unrestricted access to shell commands, production secrets, customer data, or irreversible tools.
- **Audit records:** the audit log uses hash-linked records for tamper evidence, but it is stored in the same database and is not an immutable external ledger.
- **Operational data:** runs, messages, memory, artifacts, and audit events may contain sensitive prompts and outputs. Define retention, backup, deletion, and access procedures before handling sensitive data.

Report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## Repository layout

```text
.
├── .github/                 # CI and GitHub contribution templates
├── docs/                    # Architecture and release guidance
├── drizzle/                 # Generated database migrations
├── scripts/                 # Encryption-key generation utility
├── src/app/                 # Next.js pages and API route handlers
├── src/components/          # Operator console and panels
├── src/db/                  # Drizzle schema and PostgreSQL connection
├── src/lib/agent/            # Orchestration, LLM, tools, memory, safety, metrics
├── src/lib/api/              # API response and request guard helpers
├── .env.example
├── LICENSE                  # Apache License 2.0
├── NOTICE
├── proxy.ts                 # Production access gate and security headers
└── README.md
```

## License

This project is licensed under the [Apache License, Version 2.0](LICENSE). The license permits commercial use, modification, distribution, patent use, and private use, subject to its conditions. Third-party packages retain their own licenses. See the official [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

For the current Groq model identifiers, tier labels, limits, and reasoning parameter compatibility, see [docs/GROQ_MODEL_MATRIX.md](docs/GROQ_MODEL_MATRIX.md). For first-time GitHub repository creation, About metadata, CLI publishing steps, and post-publication settings, see [docs/GITHUB_PUBLISHING.md](docs/GITHUB_PUBLISHING.md).

## Repository metadata suggestion

- **Repository name:** `nexus-ai-agent`
- **Package publishing:** this is an application repository, not an npm package (`private: true` prevents accidental npm publication).
- **GitHub description:** `Arabic-first AI agent control plane with PostgreSQL memory, Groq model routing, tool orchestration, audit trails, and security diagnostics.`
- **Topics:** `ai-agent`, `agent-orchestration`, `nextjs`, `typescript`, `postgresql`, `drizzle-orm`, `groq`, `llm`, `arabic`, `rtl`, `llm-security`
