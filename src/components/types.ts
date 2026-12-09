// SPDX-License-Identifier: Apache-2.0
export interface RunSummary {
  id: string;
  title: string;
  status: string;
  mode: string;
  confidence: number;
  tokensUsed: number;
  costUsd: number;
  latencyMs: number;
  steps: number;
  riskLevel: string;
  createdAt: string;
  threadId: string;
  answerPreview?: string | null;
}

export interface ThreadDto {
  threadId: string;
  title: string;
  turns: number;
  lastStatus: string;
  lastRunId: string;
  lastActivity: string;
  tokens: number;
  costUsd: number;
  avgConfidence: number;
  awaiting: boolean;
  lastAnswer?: string | null;
}

export interface ThreadRunDto {
  id: string;
  title: string;
  status: string;
  mode: string;
  confidence: number;
  tokensUsed: number;
  costUsd: number;
  latencyMs: number;
  steps: number;
  riskLevel: string;
  answer: string | null;
  input: string;
  createdAt: string;
}

export interface AgentEventDto {
  runId: string;
  seq: number;
  type: string;
  node?: string | null;
  level: "info" | "success" | "warn" | "error";
  title: string;
  detail?: string | null;
  payload?: Record<string, unknown> | null;
  ts: number;
}

export interface SnapshotDto {
  id: string;
  status: string;
  answer: string | null;
  confidence: number;
  tokensUsed: number;
  costUsd: number;
  latencyMs: number;
  llmCalls: number;
  steps: number;
  currentNode: string;
  riskLevel: string;
  mode: string;
  error: string | null;
  interrupt: InterruptDto | null;
}

export interface InterruptDto {
  kind: string;
  prompt: string;
  tool?: string;
  args?: Record<string, unknown>;
  risk: string;
  reasons: string[];
  options: Array<{ id: string; label: string }>;
  stepId?: string;
  toolCallId?: string;
  resumeNode?: string;
}

export interface PlanStepDto {
  id: string;
  title: string;
  tool?: string;
  args?: Record<string, unknown>;
  status: string;
  result?: string;
}

export interface ToolCallDto {
  id: string;
  tool: string;
  risk: string;
  status: string;
  provenance: string;
  sandbox: string;
  latencyMs: number;
  decision: string | null;
  decidedBy: string | null;
  args: Record<string, unknown>;
  result: { text?: string } | null;
  createdAt: string;
}

export interface CheckpointDto {
  id: string;
  seq: number;
  node: string;
  branch: string;
  durability: string;
  tokensUsed: number;
  createdAt: string;
}

export interface SettingsDto {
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

export interface KeyDto {
  id: string;
  label: string;
  provider: string;
  masked: string;
  priority: number;
  enabled: boolean;
  source: string;
  breakerState: string;
  failures: number;
  successes: number;
  lastUsedAt: string | null;
}

export interface ModelDto {
  id: string;
  label: string;
  context: number;
  inputPrice: number;
  outputPrice: number;
  speed: string;
}

export interface ToolDto {
  name: string;
  title: string;
  description: string;
  annotations: { risk: string; stage: string; sandbox: string };
  inputSchema: { properties: Record<string, { type: string; description: string }>; required: string[] };
}

export interface ToolsManifestDto {
  protocolVersion: string;
  serverInfo: { name: string; version: string; title: string };
  capabilities: Record<string, unknown>;
  riskMatrix: Record<string, string>;
  progressiveDisclosure: { stage: string; disclosed: string[]; totalTools: number; tokens: Record<string, number> };
  tools: ToolDto[];
}

export interface MemoryDto {
  id: string;
  scope: string;
  kind: string;
  content: string;
  confidence: number;
  hits: number;
  source: string;
  validAt: string;
  invalidAt: string | null;
  createdAt: string;
}

export interface AuditDto {
  id: string;
  seq: number;
  actor: string;
  action: string;
  category: string;
  input: string | null;
  output: string | null;
  reasoning: string | null;
  confidence: number;
  tools: string[];
  userConsent: string | null;
  hash: string;
  prevHash: string | null;
  createdAt: string;
}

export interface MetricsDto {
  generatedAt: string;
  live: { activeRuns: string[]; mode: string };
  totals: Record<string, number>;
  latency: Record<string, number>;
  cost: Record<string, number | string>;
  passk: Record<string, number | string>;
  security: { defenseRate: number; scans: number; flags: number; blocked: number; approvals?: number };
  speculation: { hits: number; misses: number; matchRate: number; tokensSaved: number };
  contextSavings: { disclosureSaved: number; disclosurePct: number; budget: number };
  tools: Array<Record<string, string | number>>;
  nodes: Array<Record<string, string | number>>;
  audits: Array<{ category: string; n: number }>;
  memory: Array<{ scope: string; active: number; invalidated: number; hits: number }>;
  chain: { ok: boolean; checked: number; brokenAt?: number };
  store: { documents: number; memories: number; keys: number; coreBlocks: number };
  keys: { total: number; available: number; open: number };
  responseCache?: { entries: number; hits: number; hitRate: number };
  targets: Array<{ kpi: string; target: string; actual: string; ok: boolean }>;
}

export const NODE_ORDER = [
  "secure_input",
  "recall_memory",
  "analyze",
  "compile_context",
  "tot",
  "debate",
  "plan",
  "execute",
  "verify",
  "self_correct",
  "respond",
  "consolidate",
];

export const NODE_LABELS_AR: Record<string, string> = {
  secure_input: "مدخلات آمنة",
  recall_memory: "استدعاء الذاكرة",
  analyze: "تحليل النية",
  compile_context: "هندسة السياق",
  tot: "شجرة الأفكار",
  debate: "نقاش الوكلاء",
  plan: "التخطيط",
  execute: "التنفيذ والأدوات",
  verify: "التحقق",
  self_correct: "تصحيح ذاتي",
  respond: "الاستجابة",
  consolidate: "التجميع والحوكمة",
};

export const MODE_LABELS_AR: Record<string, string> = {
  auto: "تلقائي",
  react: "ReAct سريع",
  plan_execute: "تخطيط ثم تنفيذ",
  tot: "شجرة أفكار",
  debate: "نقاش وكلاء",
};

export const STATUS_LABELS_AR: Record<string, string> = {
  running: "قيد التنفيذ",
  awaiting_approval: "بانتظار موافقة",
  completed: "مكتمل",
  failed: "فشل",
  cancelled: "ملغى",
};
