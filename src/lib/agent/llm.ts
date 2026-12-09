// SPDX-License-Identifier: Apache-2.0
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentApiKeys, agentSettings } from "@/db/schema";
import { estimateTokens, type BreakerState, type ChatMessage } from "./types";
import { decryptSecret } from "./secrets";
import { orderEligibleKeys } from "./keypool";
import { groqReasoningEffort } from "./model-params";
import { analyzePrompt } from "./promptcache";
import { simulate } from "./simulator";

/**
 * Layer 6 — Circuit Breaker + Token Rate Limiter, plus the Groq key pool.
 * Multiple API keys are supported (ENV + DB) with round-robin scheduling,
 * per-key breaker state and per-model fallback chain (Section 16.1).
 */

export const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export interface ModelSpec {
  id: string;
  label: string;
  context: number;
  inputPrice: number; // USD per 1M tokens
  outputPrice: number;
  speed: "instant" | "balanced" | "deep";
  supportsReasoningEffort: boolean;
}

export const MODEL_CATALOG: ModelSpec[] = [
  { id: "qwen/qwen3.8-27b", label: "Qwen3.8 27B (Preview)", context: 131072, inputPrice: 0.8, outputPrice: 4.0, speed: "balanced", supportsReasoningEffort: true },
  { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B", context: 131072, inputPrice: 0.33, outputPrice: 0.71, speed: "deep", supportsReasoningEffort: true },
  { id: "openai/gpt-oss-20b", label: "GPT-OSS 20B", context: 131072, inputPrice: 0.17, outputPrice: 0.36, speed: "instant", supportsReasoningEffort: true },
  { id: "openai/gpt-oss-safeguard-20b", label: "GPT-OSS Safeguard 20B (Preview)", context: 131072, inputPrice: 0.17, outputPrice: 0.36, speed: "instant", supportsReasoningEffort: false },
  { id: "meta-llama/llama-prompt-guard-2-86m", label: "Llama Prompt Guard 2 86M (Preview)", context: 512, inputPrice: 0.04, outputPrice: 0.04, speed: "instant", supportsReasoningEffort: false },
  { id: "meta-llama/llama-prompt-guard-2-22m", label: "Llama Prompt Guard 2 22M (Preview)", context: 512, inputPrice: 0.03, outputPrice: 0.03, speed: "instant", supportsReasoningEffort: false },
];

const DEFAULT_SPEC: ModelSpec = {
  id: "unknown",
  label: "Unknown model",
  context: 32000,
  inputPrice: 0.5,
  outputPrice: 1,
  speed: "balanced",
  supportsReasoningEffort: false,
};

export function specFor(model: string): ModelSpec {
  return MODEL_CATALOG.find((m) => m.id === model) ?? { ...DEFAULT_SPEC, id: model, label: model };
}

export function costOf(model: string, prompt: number, completion: number): number {
  const spec = specFor(model);
  return Number(
    ((prompt / 1_000_000) * spec.inputPrice + (completion / 1_000_000) * spec.outputPrice).toFixed(6),
  );
}

export function maskKey(key: string): string {
  if (key.length <= 10) return `${key.slice(0, 2)}****`;
  return `${key.slice(0, 7)}****${key.slice(-4)}`;
}

/* ------------------------------------------------------------------ */
/* Circuit breaker                                                     */
/* ------------------------------------------------------------------ */

const FAILURE_THRESHOLD = 5;
const RESET_TIMEOUT_MS = 20_000;

export function nextBreakerState(
  state: BreakerState,
  failures: number,
  openedAt: Date | null,
): { state: BreakerState; allow: boolean } {
  if (state === "CLOSED") return { state, allow: failures < FAILURE_THRESHOLD };
  if (state === "OPEN") {
    const elapsed = openedAt ? Date.now() - openedAt.getTime() : RESET_TIMEOUT_MS + 1;
    if (elapsed >= RESET_TIMEOUT_MS) return { state: "HALF_OPEN", allow: true };
    return { state, allow: false };
  }
  return { state: "HALF_OPEN", allow: true };
}

/* ------------------------------------------------------------------ */
/* Token rate limiter (sliding window, per user)                       */
/* ------------------------------------------------------------------ */

interface WindowEntry {
  userId: string;
  stamps: Array<{ at: number; tokens: number }>;
}
const windows = new Map<string, WindowEntry>();

export class RateLimitResult {
  constructor(
    public allowed: boolean,
    public used: number,
    public limit: number,
    public retryAfterMs: number,
  ) {}
}

export function checkTokenBudget(userId: string, limitPerMinute: number, incoming = 0): RateLimitResult {
  const now = Date.now();
  const entry = windows.get(userId) ?? { userId, stamps: [] };
  entry.stamps = entry.stamps.filter((s) => now - s.at < 60_000);
  windows.set(userId, entry);
  const used = entry.stamps.reduce((a, b) => a + b.tokens, 0);
  if (used + incoming > limitPerMinute) {
    const oldest = entry.stamps[0];
    return new RateLimitResult(false, used, limitPerMinute, oldest ? 60_000 - (now - oldest.at) : 5_000);
  }
  return new RateLimitResult(true, used, limitPerMinute, 0);
}

export function consumeTokens(userId: string, tokens: number): void {
  const entry = windows.get(userId) ?? { userId, stamps: [] };
  entry.stamps.push({ at: Date.now(), tokens });
  windows.set(userId, entry);
}

/* ------------------------------------------------------------------ */
/* Key pool                                                            */
/* ------------------------------------------------------------------ */

export interface PoolKey {
  id: string;
  label: string;
  keyValue: string;
  provider: string;
  priority: number;
  source: string;
  breakerState: BreakerState;
  enabled: boolean;
  failures: number;
  successes: number;
  openedAt: Date | null;
  lastUsedAt: Date | null;
}

export function envKeys(): Array<{ label: string; keyValue: string }> {
  const out: Array<{ label: string; keyValue: string }> = [];
  const push = (label: string, raw?: string | null) => {
    if (!raw) return;
    raw
      .split(/[,\s]+/)
      .map((k) => k.trim())
      .filter(Boolean)
      .forEach((k, i) => out.push({ label: raw.includes(",") ? `${label}#${i + 1}` : label, keyValue: k }));
  };
  push("GROQ_API_KEY", process.env.GROQ_API_KEY);
  push("GROQ_API_KEYS", process.env.GROQ_API_KEYS);
  for (let i = 1; i <= 6; i += 1) push(`GROQ_API_KEY_${i}`, process.env[`GROQ_API_KEY_${i}`]);
  const seen = new Set<string>();
  return out.filter((k) => (seen.has(k.keyValue) ? false : (seen.add(k.keyValue), true)));
}

export async function loadKeyPool(): Promise<PoolKey[]> {
  const rows = await db
    .select()
    .from(agentApiKeys)
    .orderBy(sql`${agentApiKeys.priority} asc`);
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    keyValue: decryptSecret(r.keyValue),
    provider: r.provider,
    priority: r.priority,
    source: r.source,
    enabled: r.enabled,
    breakerState: r.breakerState as BreakerState,
    failures: r.failures,
    successes: r.successes,
    openedAt: r.openedAt,
    lastUsedAt: r.lastUsedAt,
  }));
}

const inFlightKeys = new Set<string>();

export async function acquireKey(exclude: string[] = []): Promise<PoolKey | null> {
  const pool = await loadKeyPool();
  const candidates = orderEligibleKeys(pool, exclude, inFlightKeys);
  for (const key of candidates) {
    const decision = nextBreakerState(key.breakerState, key.failures, key.openedAt);
    if (!decision.allow) continue;

    // Reserve before awaiting the database update so concurrent requests in
    // this process do not all select the same credential.
    inFlightKeys.add(key.id);
    const leasedAt = new Date();
    try {
      await db
        .update(agentApiKeys)
        .set({
          breakerState: decision.state,
          openedAt: decision.state === "HALF_OPEN" ? null : key.openedAt,
          lastUsedAt: leasedAt,
        })
        .where(eq(agentApiKeys.id, key.id));
      key.breakerState = decision.state;
      key.openedAt = decision.state === "HALF_OPEN" ? null : key.openedAt;
      key.lastUsedAt = leasedAt;
      return key;
    } catch (error) {
      inFlightKeys.delete(key.id);
      throw error;
    }
  }
  return null;
}

export function releaseKey(keyId: string): void {
  inFlightKeys.delete(keyId);
}

async function markKeyResult(keyId: string, ok: boolean): Promise<void> {
  try {
    const row = await db.select().from(agentApiKeys).where(eq(agentApiKeys.id, keyId)).limit(1);
    if (!row[0]) return;
    const current = row[0];
    if (ok) {
      await db
        .update(agentApiKeys)
        .set({
          failures: 0,
          successes: current.successes + 1,
          breakerState: "CLOSED",
          openedAt: null,
          lastUsedAt: new Date(),
        })
        .where(eq(agentApiKeys.id, keyId));
      return;
    }
    const failures = current.failures + 1;
    const open = failures >= FAILURE_THRESHOLD;
    await db
      .update(agentApiKeys)
      .set({
        failures,
        breakerState: open ? "OPEN" : current.breakerState,
        openedAt: open ? new Date() : current.openedAt,
        lastUsedAt: new Date(),
      })
      .where(eq(agentApiKeys.id, keyId));
  } catch {
    /* stats are best-effort */
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export async function loadSettings() {
  const rows = await db.select().from(agentSettings).where(eq(agentSettings.id, "default")).limit(1);
  if (!rows[0]) throw new Error("agent settings missing — run bootstrap");
  return rows[0];
}

/* ------------------------------------------------------------------ */
/* Chat completion                                                     */
/* ------------------------------------------------------------------ */

export type LlmPurpose =
  | "analyze"
  | "plan"
  | "act"
  | "verify"
  | "reflect"
  | "respond"
  | "debate"
  | "thoughts"
  | "memory"
  | "quarantine";

export interface ChatRequest {
  purpose: LlmPurpose;
  messages: ChatMessage[];
  tier?: "primary" | "fast" | "reasoning" | "fallback";
  model?: string;
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  reasoningEffort?: string;
  stream?: boolean;
  timeoutMs?: number;
  simHint?: Record<string, unknown>;
  onDelta?: (chunk: string) => void;
}

export interface ChatResult {
  content: string;
  model: string;
  keyLabel: string;
  usage: { prompt: number; completion: number; total: number };
  latencyMs: number;
  costUsd: number;
  simulated: boolean;
  finishReason?: string;
  cache?: { stableRatio: number; prefixHash: string };
}

export class LlmError extends Error {
  constructor(message: string, public status = 0) {
    super(message);
    this.name = "LlmError";
  }
}

function toWireMessages(messages: ChatMessage[]) {
  // System block first and byte-stable → enables Groq's server-side prefix cache.
  const system = messages.filter((m) => m.role === "system");
  const rest = messages.filter((m) => m.role !== "system");
  return [...system, ...rest].map((m) => ({ role: m.role, content: m.content }));
}

export async function chat(req: ChatRequest): Promise<ChatResult> {
  const settings = await loadSettings();
  const tier = req.tier ?? "primary";
  const modelChain = [
    req.model,
    tier === "fast" ? settings.fastModel : tier === "reasoning" ? settings.reasoningModel : settings.primaryModel,
    settings.primaryModel,
    settings.fallbackModel,
  ].filter((m): m is string => Boolean(m));
  const chain = Array.from(new Set(modelChain));

  const pool = await loadKeyPool();
  if (settings.simulation) {
    return runSimulated(req, chain[0] ?? settings.primaryModel);
  }
  if (pool.length === 0) {
    if (process.env.NODE_ENV === "production") {
      throw new LlmError("لا توجد مفاتيح Groq مضبوطة في بيئة الإنتاج. أضف مفتاحاً من إعدادات التشغيل.", 503);
    }
    return runSimulated(req, chain[0] ?? settings.primaryModel);
  }
  if (!pool.some((key) => key.enabled && key.provider === "groq")) {
    throw new LlmError("لا يوجد مفتاح Groq مفعّل. فعّل مفتاحاً من الإعدادات أو أضف GROQ_API_KEY.", 503);
  }
  const badKeys: string[] = [];
  let lastError: LlmError | null = null;
  let modelIdx = 0;
  let guard = 0;
  let shrinkRetries = 0;
  let attempt: ChatRequest = { ...req };

  // Correct failure attribution:
  //  400/404/422 → the MODEL is unavailable on this account: advance the model
  //                chain and KEEP the key (a valid key must never be punished
  //                for a model_not_found error).
  //  401/403/429/5xx/network → the KEY or transport is at fault: blacklist it
  //                and retry the same model with the next key.
  while (modelIdx < chain.length && guard < 60) {
    guard += 1;
    const model = chain[modelIdx];
    const key = await acquireKey(badKeys);
    if (!key) {
      lastError = new LlmError("جميع مفاتيح Groq في حالة OPEN (مفتاح الدائرة) أو مستبعدة", 503);
      break;
    }
    const started = Date.now();
    try {
      const result = await callGroq(key, model, attempt, started);
      void markKeyResult(key.id, true);
      return result;
    } catch (err) {
      const e = err instanceof LlmError ? err : new LlmError(String(err));
      lastError = new LlmError(`${model} ← ${e.message}`, e.status);
      if (e.status === 429) {
        // A quota-limited key is skipped for this run, but is not marked as
        // unhealthy and does not trip its circuit breaker.
        if (!badKeys.includes(key.id)) badKeys.push(key.id);
        const activeKeyCount = pool.filter((candidate) => candidate.enabled && candidate.provider === "groq").length;
        if (badKeys.length >= activeKeyCount) {
          badKeys.length = 0;
          modelIdx += 1;
        }
        continue;
      }
      if (e.status === 413 || /context_length|maximum context|too many tokens|reduce the length/i.test(e.message)) {
        // Context overflow: shrink the request in place and retry the same key.
        shrinkRetries += 1;
        attempt = {
          ...attempt,
          maxTokens: Math.max(256, Math.floor((attempt.maxTokens ?? 2048) / 2)),
          messages: attempt.messages.map((m, i) =>
            i === 0 ? { ...m, content: m.content.slice(0, Math.max(1500, Math.floor(m.content.length / 2))) } : m,
          ),
        };
        if (shrinkRetries > 2) {
          shrinkRetries = 0;
          modelIdx += 1;
        }
        continue;
      }
      if (e.status === 400 || e.status === 404 || e.status === 422) {
        modelIdx += 1;
        continue;
      }
      void markKeyResult(key.id, false);
      if (!badKeys.includes(key.id)) badKeys.push(key.id);
      const activeKeyCount = pool.filter((candidate) => candidate.enabled && candidate.provider === "groq").length;
      if (badKeys.length >= activeKeyCount) {
        badKeys.length = 0;
        modelIdx += 1;
      }
    } finally {
      releaseKey(key.id);
    }
  }

  // Never substitute a simulated answer after a live provider failed: that
  // would make a degraded run look like a real model response.
  throw lastError ?? new LlmError("تعذّر إكمال الطلب عبر نماذج Groq المتاحة.", 503);
}

async function callGroq(
  key: PoolKey,
  model: string,
  req: ChatRequest,
  started: number,
): Promise<ChatResult> {
  const settings = await loadSettings();
  const spec = specFor(model);
  const body: Record<string, unknown> = {
    model,
    messages: toWireMessages(req.messages),
    temperature: req.temperature ?? settings.temperature,
    max_completion_tokens: req.maxTokens ?? settings.maxTokens,
    top_p: req.topP ?? settings.topP,
    stream: Boolean(req.stream && req.onDelta),
  };
  if (req.json) body.response_format = { type: "json_object" };
  if (spec.supportsReasoningEffort) {
    const effort = groqReasoningEffort(model, req.reasoningEffort ?? settings.reasoningEffort);
    if (effort) body.reasoning_effort = effort;
  }

  const insight = analyzePrompt(
    req.messages.find((m) => m.role === "system")?.content ?? "",
    req.messages.filter((m) => m.role !== "system").map((m) => m.content).join("\n"),
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 60_000);
  let res: Response;
  try {
    res = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key.keyValue}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    throw new LlmError(`فشل الاتصال بـ Groq: ${String(err)}`, 502);
  }

  if (!res.ok) {
    clearTimeout(timer);
    const text = await res.text().catch(() => "");
    throw new LlmError(`Groq ${res.status}: ${text.slice(0, 240)}`, res.status);
  }

  try {
    if (req.stream && req.onDelta && res.body) {
      return await readSse(res, req.onDelta, model, key.label, started, insight);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const content = data.choices?.[0]?.message?.content ?? "";
    const prompt = data.usage?.prompt_tokens ?? estimateTokens(JSON.stringify(toWireMessages(req.messages)));
    const completion = data.usage?.completion_tokens ?? estimateTokens(content);
    return {
      content,
      model,
      keyLabel: key.label,
      usage: { prompt, completion, total: prompt + completion },
      latencyMs: Date.now() - started,
      costUsd: costOf(model, prompt, completion),
      simulated: false,
      finishReason: data.choices?.[0]?.finish_reason,
      cache: { stableRatio: insight.stableRatio, prefixHash: insight.prefixHash },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function readSse(
  res: Response,
  onDelta: (chunk: string) => void,
  model: string,
  keyLabel: string,
  started: number,
  insight: { stableRatio: number; prefixHash: string },
): Promise<ChatResult> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let usage = { prompt: 0, completion: 0, total: 0 };
  let finishReason: string | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
          x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } };
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) {
          content += delta;
          onDelta(delta);
        }
        if (json.choices?.[0]?.finish_reason) finishReason = json.choices[0].finish_reason;
        const u = json.x_groq?.usage ?? json.usage;
        if (u) {
          usage = {
            prompt: u.prompt_tokens ?? usage.prompt,
            completion: u.completion_tokens ?? usage.completion,
            total: u.total_tokens ?? usage.total,
          };
        }
      } catch {
        /* ignore keep-alive lines */
      }
    }
  }

  if (!usage.total) {
    usage = { prompt: 0, completion: estimateTokens(content), total: estimateTokens(content) };
  }
  return {
    content,
    model,
    keyLabel,
    usage,
    latencyMs: Date.now() - started,
    costUsd: costOf(model, usage.prompt, usage.completion),
    simulated: false,
    finishReason,
    cache: { stableRatio: insight.stableRatio, prefixHash: insight.prefixHash },
  };
}

async function runSimulated(req: ChatRequest, model: string, degraded = false): Promise<ChatResult> {
  const started = Date.now();
  const content = simulate(req.purpose, req.messages, req.simHint ?? {}, req.json ?? false);
  if (req.onDelta && req.stream) {
    const chunks: string[] = [];
    for (let i = 0; i < content.length; i += 6) chunks.push(content.slice(i, i + 6));
    if (chunks.length === 0) chunks.push(content);
    for (const chunk of chunks) {
      await new Promise((r) => setTimeout(r, 8));
      req.onDelta(chunk);
    }
  }
  const prompt = estimateTokens(JSON.stringify(toWireMessages(req.messages)));
  const completion = estimateTokens(content);
  await new Promise((r) => setTimeout(r, 120));
  return {
    content,
    model: degraded ? `${model} (degraded→sim)` : "nexus-simulation-engine",
    keyLabel: degraded ? "fallback:simulation" : "simulation",
    usage: { prompt, completion, total: prompt + completion },
    latencyMs: Date.now() - started,
    costUsd: 0,
    simulated: true,
    finishReason: degraded ? "degraded" : "simulated",
  };
}

/** Robust JSON extraction for LLM output (handles code fences + prose). */
export function parseJson<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  const cleaned = raw
    .replace(/^\uFEFF/, "")
    .replace(/```json/gi, "```")
    .trim();
  const candidates: string[] = [];
  if (cleaned.startsWith("{") || cleaned.startsWith("[")) candidates.push(cleaned);
  const fenced = cleaned.match(/```([\s\S]*?)```/);
  if (fenced) candidates.push(fenced[1].trim());
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  const firstBracket = cleaned.indexOf("[");
  const lastBracket = cleaned.lastIndexOf("]");
  if (firstBracket >= 0 && lastBracket > firstBracket) candidates.push(cleaned.slice(firstBracket, lastBracket + 1));

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as T;
    } catch {
      /* try next */
    }
  }
  return fallback;
}

/** Live model list from Groq (GET /openai/v1/models) via the pool's first usable key. */
export async function fetchGroqModels(): Promise<{
  ok: boolean;
  status: number;
  keyLabel: string;
  models: Array<{ id: string; context_length?: number; owned_by?: string }>;
  chatModels: string[];
  guardModels: string[];
  error?: string;
}> {
  const key = await acquireKey();
  if (!key) {
    return { ok: false, status: 0, keyLabel: "—", models: [], chatModels: [], guardModels: [], error: "لا مفتاح متاح في المجمع" };
  }
  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${key.keyValue}` },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, status: res.status, keyLabel: key.label, models: [], chatModels: [], guardModels: [], error: text.slice(0, 240) };
    }
    const data = JSON.parse(text) as { data?: Array<{ id: string; context_length?: number; owned_by?: string }> };
    const models = (data.data ?? []).map((m) => ({ id: m.id, context_length: m.context_length, owned_by: m.owned_by }));
    const audio = /^(whisper|distil-whisper|playai|canopylabs\/orpheus)/i;
    const guardModels = models.filter((m) => /prompt-guard|safeguard/i.test(m.id)).map((m) => m.id);
    const chatModels = models.filter((m) => !audio.test(m.id) && !/prompt-guard/i.test(m.id)).map((m) => m.id);
    return { ok: true, status: res.status, keyLabel: key.label, models, chatModels, guardModels };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      keyLabel: key.label,
      models: [],
      chatModels: [],
      guardModels: [],
      error: String(err instanceof Error ? err.message : err).slice(0, 240),
    };
  } finally {
    releaseKey(key.id);
  }
}

export async function chatJson<T>(req: Omit<ChatRequest, "json"> & { json?: boolean }, fallback: T): Promise<{ data: T; result: ChatResult }> {
  const result = await chat({ ...req, json: true });
  return { data: parseJson<T>(result.content, fallback), result };
}
