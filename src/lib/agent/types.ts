// SPDX-License-Identifier: Apache-2.0
/**
 * NEXUS Enterprise AI Agent v3.0 — core types (Section 16.2 NexusState)
 */

export type Role = "system" | "user" | "assistant" | "tool";

export interface ChatMessage {
  role: Role;
  content: string;
  name?: string;
  provenance?: Provenance;
}

export type RiskLevel = "low" | "medium" | "high";
export type Provenance = "trusted" | "untrusted" | "quarantined";
export type RunStatus =
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "cancelled";
export type AgentMode = "react" | "plan_execute" | "tot" | "debate" | "auto";
export type BreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface SecurityFlag {
  code: string;
  severity: RiskLevel;
  message: string;
  evidence?: string;
  defense: string;
}

export interface ContextLayer {
  id: string;
  label: string;
  priority: number;
  budget: number;
  tokens: number;
  content: string;
  compressed: boolean;
  isolated: boolean;
}

export interface PlanStep {
  id: string;
  title: string;
  tool?: string;
  args?: Record<string, unknown>;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  result?: string;
  tokens?: number;
}

export interface ToolResult {
  tool: string;
  ok: boolean;
  text: string;
  data?: unknown;
  provenance: Provenance;
  tokens: number;
  latencyMs: number;
  sandbox: string;
  speculative?: boolean;
}

export interface MemoryHit {
  id: string;
  scope: string;
  kind: string;
  content: string;
  score: number;
  validAt?: string;
}

export interface InterruptRequest {
  kind: "tool_approval" | "high_risk_review" | "clarification";
  resumeNode?: string;
  stepId?: string;
  toolCallId?: string;
  prompt: string;
  tool?: string;
  args?: Record<string, unknown>;
  risk: RiskLevel;
  reasons: string[];
  options: Array<{ id: string; label: string }>;
}

export interface ThoughtNode {
  id: string;
  parentId: string | null;
  thought: string;
  score: number;
  depth: number;
  tokens: number;
  children: string[];
  status: "open" | "pruned" | "explored" | "goal";
}

export interface DebateMessage {
  round: number;
  senderRole: "proposer" | "challenger" | "defender" | "judge" | "supervisor";
  messageType: "propose" | "challenge" | "defend" | "judge";
  content: string;
  confidence: number;
  evidence: string[];
}

export interface TokenUsage {
  prompt: number;
  completion: number;
  total: number;
}

export interface NexusState {
  runId: string;
  threadId: string;
  userId: string;
  mode: AgentMode;
  task: string;
  intent: string;
  complexity: "simple" | "medium" | "complex";
  messages: ChatMessage[];
  plan: PlanStep[];
  toolResults: ToolResult[];
  observations: string[];
  scratchpad: string[];
  contextLayers: ContextLayer[];
  memoryBlocks: MemoryHit[];
  thoughts: ThoughtNode[];
  debate: DebateMessage[];
  confidence: number;
  riskLevel: RiskLevel;
  securityFlags: SecurityFlag[];
  steps: number;
  llmCalls: number;
  tokens: TokenUsage;
  costUsd: number;
  speculativeMatches: number;
  speculativeRollbacks: number;
  tokensSaved: number;
  coreMemory?: string;
  ragSnippets?: string;
  toolManifest?: string;
  history?: string;
  corrections: number;
  approvals: Record<string, "approved" | "denied" | "edited">;
  answer?: string;
  verification?: { ok: boolean; score: number; notes: string };
  reflection?: string;
  interrupt?: InterruptRequest | null;
  status: RunStatus;
  error?: string;
  startedAt: number;
  nodeTrace: Array<{ node: string; at: number; ms: number; tokens: number }>;
}

export type AgentEventType =
  | "run.started"
  | "node.enter"
  | "node.exit"
  | "security.scan"
  | "security.flag"
  | "context.compiled"
  | "context.compressed"
  | "memory.recall"
  | "memory.write"
  | "plan.created"
  | "plan.step"
  | "thought.branch"
  | "thought.pruned"
  | "debate.message"
  | "llm.request"
  | "llm.response"
  | "answer.delta"
  | "tool.selected"
  | "tool.call"
  | "tool.result"
  | "tool.blocked"
  | "tool.approval_required"
  | "speculative.match"
  | "speculative.rollback"
  | "breaker.state"
  | "rate_limit"
  | "verify.result"
  | "self_correct"
  | "checkpoint.saved"
  | "interrupt"
  | "resume"
  | "metrics"
  | "run.completed"
  | "run.failed";

export interface AgentEvent {
  runId: string;
  seq: number;
  type: AgentEventType;
  node?: string;
  level: "info" | "success" | "warn" | "error";
  title: string;
  detail?: string;
  payload?: Record<string, unknown> | null;
  ts: number;
}

export interface SettingsRow {
  id: string;
  primaryModel: string;
  fallbackModel: string;
  fastModel: string;
  reasoningModel: string;
  guardModel: string;
  useModelGuard: boolean;
  temperature: number;
  maxTokens: number;
  topP: number;
  reasoningEffort: string;
  contextBudget: number;
  tokensPerMinute: number;
  maxSteps: number;
  maxDebateRounds: number;
  beamWidth: number;
  confidenceThreshold: number;
  humanApproval: boolean;
  speculation: boolean;
  strictSecurity: boolean;
  simulation: boolean;
}

export function createInitialState(partial: {
  runId: string;
  threadId: string;
  userId: string;
  task: string;
  mode: AgentMode;
}): NexusState {
  return {
    runId: partial.runId,
    threadId: partial.threadId,
    userId: partial.userId,
    mode: partial.mode,
    task: partial.task,
    intent: "",
    complexity: "simple",
    messages: [],
    plan: [],
    toolResults: [],
    observations: [],
    scratchpad: [],
    contextLayers: [],
    memoryBlocks: [],
    thoughts: [],
    debate: [],
    confidence: 0,
    riskLevel: "low",
    securityFlags: [],
    steps: 0,
    llmCalls: 0,
    tokens: { prompt: 0, completion: 0, total: 0 },
    costUsd: 0,
    speculativeMatches: 0,
    speculativeRollbacks: 0,
    corrections: 0,
    approvals: {},
    tokensSaved: 0,
    status: "running",
    interrupt: null,
    startedAt: Date.now(),
    nodeTrace: [],
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Arabic-aware heuristic: CJK/Arabic scripts pack more meaning per char.
  const arabic = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const other = text.length - arabic;
  return Math.max(1, Math.ceil(arabic / 2.4 + other / 3.9));
}
