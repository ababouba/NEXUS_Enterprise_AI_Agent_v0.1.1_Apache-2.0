// SPDX-License-Identifier: Apache-2.0
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const uid = () => crypto.randomUUID();
const now = () => new Date();

/**
 * NEXUS Enterprise AI Agent — persistence layer.
 * Every table maps to a pillar of the architecture reference:
 *  - agentApiKeys      → multi-key pool + per-key circuit breaker (Layer 6)
 *  - agentSettings     → AgentConfig (Section 16.1)
 *  - runs              → NexusState root record
 *  - checkpoints       → durable execution / time-travel branching (Section 6.5, 7)
 *  - runEvents         → astream_events equivalent, replayable event journal
 *  - toolCalls         → MCP tool surface + risk matrix (Section 5.5.5, 14)
 *  - memories          → hybrid long-term memory, bi-temporal (Section 8)
 *  - documents         → archival vector/RAG store
 *  - debateMessages    → multi-agent debate + consensus (Section 5.4)
 *  - auditEvents       → append-only hash-chained Decision Audit Trail (Section 5.7)
 *  - artifacts         → produced artifacts (A2A Artifacts)
 *  - speculativeCache  → PASTE pattern-aware speculative tool execution (Section 11.5)
 */

export const agentApiKeys = pgTable(
  "agent_api_keys",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    label: text("label").notNull(),
    provider: text("provider").notNull().default("groq"),
    keyValue: text("key_value").notNull(),
    priority: integer("priority").notNull().default(100),
    enabled: boolean("enabled").notNull().default(true),
    source: text("source").notNull().default("env"),
    breakerState: text("breaker_state").notNull().default("CLOSED"),
    failures: integer("failures").notNull().default(0),
    successes: integer("successes").notNull().default(0),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("keys_provider_idx").on(t.provider)],
);

export const agentSettings = pgTable(
  "agent_settings",
  {
    id: text("id").primaryKey().$defaultFn(() => "default"),
    primaryModel: text("primary_model").notNull().default("qwen/qwen3.8-27b"),
    fallbackModel: text("fallback_model").notNull().default("openai/gpt-oss-120b"),
    fastModel: text("fast_model").notNull().default("openai/gpt-oss-20b"),
    reasoningModel: text("reasoning_model").notNull().default("qwen/qwen3.8-27b"),
    guardModel: text("guard_model").notNull().default("meta-llama/llama-prompt-guard-2-86m"),
    useModelGuard: boolean("use_model_guard").notNull().default(true),
    temperature: doublePrecision("temperature").notNull().default(0.6),
    maxTokens: integer("max_tokens").notNull().default(2048),
    topP: doublePrecision("top_p").notNull().default(0.95),
    reasoningEffort: text("reasoning_effort").notNull().default("default"),
    contextBudget: integer("context_budget").notNull().default(24000),
    tokensPerMinute: integer("tokens_per_minute").notNull().default(60000),
    maxSteps: integer("max_steps").notNull().default(12),
    maxDebateRounds: integer("max_debate_rounds").notNull().default(3),
    beamWidth: integer("beam_width").notNull().default(3),
    confidenceThreshold: doublePrecision("confidence_threshold").notNull().default(0.62),
    humanApproval: boolean("human_approval").notNull().default(true),
    speculation: boolean("speculation").notNull().default(true),
    strictSecurity: boolean("strict_security").notNull().default(true),
    simulation: boolean("simulation").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [uniqueIndex("settings_singleton_idx").on(t.id)],
);

export const runs = pgTable(
  "runs",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    threadId: text("thread_id").notNull(),
    userId: text("user_id").notNull().default("operator"),
    title: text("title").notNull().default("مهمة جديدة"),
    input: text("input").notNull(),
    status: text("status").notNull().default("running"),
    currentNode: text("current_node").notNull().default("analyze"),
    mode: text("mode").notNull().default("react"),
    plan: jsonb("plan").$type<Array<Record<string, unknown>>>().default([]),
    answer: text("answer"),
    confidence: doublePrecision("confidence").notNull().default(0),
    riskLevel: text("risk_level").notNull().default("low"),
    tokensUsed: integer("tokens_used").notNull().default(0),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    llmCalls: integer("llm_calls").notNull().default(0),
    steps: integer("steps").notNull().default(0),
    securityFlags: jsonb("security_flags").$type<Array<Record<string, unknown>>>().default([]),
    error: text("error"),
    interruptPayload: jsonb("interrupt_payload").$type<Record<string, unknown> | null>().default(null),
    state: jsonb("state").$type<Record<string, unknown> | null>().default(null),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().$defaultFn(now),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("runs_thread_idx").on(t.threadId), index("runs_status_idx").on(t.status)],
);

export const checkpoints = pgTable(
  "checkpoints",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    runId: text("run_id").notNull(),
    seq: integer("seq").notNull(),
    node: text("node").notNull(),
    parentId: text("parent_id"),
    branch: text("branch").notNull().default("main"),
    durability: text("durability").notNull().default("sync"),
    state: jsonb("state").notNull(),
    pendingWrites: jsonb("pending_writes").$type<Array<Record<string, unknown>>>().default([]),
    tokensUsed: integer("tokens_used").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("checkpoints_run_idx").on(t.runId, t.seq)],
);

export const runEvents = pgTable(
  "run_events",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    runId: text("run_id").notNull(),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    node: text("node"),
    level: text("level").notNull().default("info"),
    title: text("title").notNull(),
    detail: text("detail"),
    payload: jsonb("payload").$type<Record<string, unknown> | null>().default(null),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("events_run_idx").on(t.runId, t.seq)],
);

export const toolCalls = pgTable(
  "tool_calls",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    runId: text("run_id").notNull(),
    tool: text("tool").notNull(),
    args: jsonb("args").$type<Record<string, unknown>>().default({}),
    risk: text("risk").notNull().default("low"),
    status: text("status").notNull().default("pending"),
    result: jsonb("result").$type<Record<string, unknown> | null>().default(null),
    provenance: text("provenance").notNull().default("trusted"),
    sandbox: text("sandbox").notNull().default("wasm-isolate"),
    latencyMs: integer("latency_ms").notNull().default(0),
    decision: text("decision"),
    decidedBy: text("decided_by"),
    speculative: boolean("speculative").notNull().default(false),
    tokensSaved: integer("tokens_saved").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("tool_calls_run_idx").on(t.runId)],
);

export const memories = pgTable(
  "memories",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    scope: text("scope").notNull().default("archival"),
    kind: text("kind").notNull().default("fact"),
    userId: text("user_id").notNull().default("operator"),
    content: text("content").notNull(),
    entities: jsonb("entities").$type<Array<string>>().default([]),
    embedding: jsonb("embedding").$type<Array<number>>().default([]),
    confidence: doublePrecision("confidence").notNull().default(0.8),
    hits: integer("hits").notNull().default(0),
    source: text("source").notNull().default("agent"),
    validAt: timestamp("valid_at", { withTimezone: true }).notNull().$defaultFn(now),
    invalidAt: timestamp("invalid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("memories_scope_idx").on(t.scope), index("memories_user_idx").on(t.userId)],
);

export const documents = pgTable(
  "documents",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    title: text("title").notNull(),
    category: text("category").notNull().default("architecture"),
    body: text("body").notNull(),
    summary: text("summary"),
    embedding: jsonb("embedding").$type<Array<number>>().default([]),
    tokens: integer("tokens").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("documents_category_idx").on(t.category)],
);

export const debateMessages = pgTable(
  "debate_messages",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    runId: text("run_id").notNull(),
    round: integer("round").notNull().default(1),
    senderRole: text("sender_role").notNull(),
    messageType: text("message_type").notNull().default("propose"),
    content: text("content").notNull(),
    confidence: doublePrecision("confidence").notNull().default(0.5),
    evidence: jsonb("evidence").$type<Array<string>>().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("debate_run_idx").on(t.runId, t.round)],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    runId: text("run_id"),
    seq: integer("seq").notNull().default(0),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    category: text("category").notNull().default("decision"),
    input: text("input"),
    output: text("output"),
    reasoning: text("reasoning"),
    confidence: doublePrecision("confidence").notNull().default(0),
    tools: jsonb("tools").$type<Array<string>>().default([]),
    stateBefore: jsonb("state_before").$type<Record<string, unknown> | null>().default(null),
    stateAfter: jsonb("state_after").$type<Record<string, unknown> | null>().default(null),
    userConsent: text("user_consent"),
    prevHash: text("prev_hash"),
    hash: text("hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("audit_run_idx").on(t.runId), index("audit_created_idx").on(t.createdAt)],
);

export const artifacts = pgTable(
  "artifacts",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    runId: text("run_id").notNull(),
    name: text("name").notNull(),
    mime: text("mime").notNull().default("text/markdown"),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [index("artifacts_run_idx").on(t.runId)],
);

export const speculativeCache = pgTable(
  "speculative_cache",
  {
    id: text("id").primaryKey().$defaultFn(uid),
    patternHash: text("pattern_hash").notNull(),
    tool: text("tool").notNull(),
    args: jsonb("args").$type<Record<string, unknown>>().default({}),
    result: jsonb("result").$type<Record<string, unknown> | null>().default(null),
    hits: integer("hits").notNull().default(0),
    matchRate: doublePrecision("match_rate").notNull().default(0),
    avgLatencyMs: integer("avg_latency_ms").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().$defaultFn(now),
  },
  (t) => [uniqueIndex("spec_pattern_idx").on(t.patternHash, t.tool)],
);

export type RunRow = typeof runs.$inferSelect;
export type MemoryRow = typeof memories.$inferSelect;
export type AuditRow = typeof auditEvents.$inferSelect;
export type ToolCallRow = typeof toolCalls.$inferSelect;
export type RunEventRow = typeof runEvents.$inferSelect;
