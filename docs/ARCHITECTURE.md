# Architecture Overview

## Runtime

NEXUS is a single Next.js application. The App Router serves the Arabic RTL control console and route handlers. Server-side agent state is persisted in PostgreSQL through Drizzle ORM and the `pg` driver. The browser does not connect directly to PostgreSQL or call Groq directly; live model requests are made by server-side code. This repository is an experimental implementation inspired by the supplied enterprise-agent reference, not a complete implementation of every named framework or protocol in that reference. The application does not currently depend on the LangGraph package: `StateGraph` is an in-repository TypeScript implementation.

## Main subsystems

### Orchestration

`src/lib/agent/runner.ts`, `graph.ts`, and `nodes.ts` implement a custom TypeScript state-graph runner (not the LangGraph library). The public run modes are `auto`, `react`, `plan_execute`, `tot`, and `debate`. Run state, events, tool calls, and application-level checkpoints are persisted, enabling inspection and selected manual resume/branch workflows. There is no Temporal/Restate outer orchestrator, no automatic crash replay guarantee, and no LangGraph `PostgresSaver` integration.

### Model gateway

`src/lib/agent/llm.ts` contains the model catalog, environment-key discovery, key selection, circuit-breaker logic, token accounting, streaming, and requests to the Groq OpenAI-compatible endpoint. Model IDs are catalog/configuration data; availability can change at the provider. Use the live model discovery/diagnostic views before selecting a model for a deployment.

### Memory

`src/lib/agent/memory.ts` stores several memory scopes in PostgreSQL. Its current vector-like representation is computed locally from normalized tokens, character trigrams, and token pairs using a deterministic hash. Retrieval combines this score with BM25-like keyword matching, entity overlap, and recency. This is a lightweight lexical approximation, not a neural embedding model, and it does not use the PostgreSQL `pgvector` extension.

### Tools

`src/lib/agent/tools.ts` declares the internal tool catalog and execution dispatch. Tools include memory and archival search, a constrained calculator, metrics lookup, artifact and memory writes, delegated agent roles, a constrained DSL runner, allow-listed HTTP retrieval, and audit export. `/api/tools` exposes an MCP-inspired discovery manifest only; it is not a wire-compatible MCP server and does not connect to external MCP servers. `/api/a2a/agent-card.json` is an unsigned discovery preview; A2A task lifecycle, signed cards, and interoperable task bindings are not implemented. Review the implementation and tool allow-list before enabling any external side effect.

### Safety and governance

`src/lib/agent/security.ts` implements pattern-based scanning, source/provenance labels, quarantine helpers, tool-risk checks, and approval-related decisions. These controls are useful defense-in-depth experiments; they do not implement a formally verified security architecture. The `/api/security/attack` endpoint runs a predefined attack test suite and should be used as a diagnostic, not as proof of safety.

### Audit and evaluation

`src/lib/agent/audit.ts` persists hash-linked audit events. `evals.ts`, `metrics.ts`, and `smoke.ts` compute observed metrics and a configurable quality-gate report. The metrics are based on this application's stored runs and are not independent benchmark results.

## Persistence

The Drizzle schema is in `src/db/schema.ts`. The application expects the schema to exist before the first request. `bootstrap()` seeds default settings and knowledge/memory content, but it does not create PostgreSQL tables. Use Drizzle Kit (`db:push` for local development or reviewed migrations for controlled deployments) before starting the application.

## Request boundary

`proxy.ts` adds HTTP security headers and enforces a single-operator HTTP Basic gate when credentials are configured. Production fails closed if the credentials or the encryption key are absent/invalid. This is not multi-user authentication. The Groq key-pool lease is in-process only and is not a distributed lock across multiple replicas. This does not replace HTTPS, SSO, authorization policies, upstream rate limiting, database protection, or a security review.
