// SPDX-License-Identifier: Apache-2.0
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { checkpoints, runEvents, runs, toolCalls } from "@/db/schema";
import { recordAudit } from "./audit";
import { closeChannel, publish, seedSeq } from "./bus";
import { bootstrap, getSettings } from "./config";
import { GRAPH, NODE_LABELS } from "./nodes";
import { executeTool, TOOL_MAP } from "./tools";
import { codeFilterToolOutput } from "./context";
import { remember } from "./memory";
import * as semanticCache from "./semanticcache";
import {
  createInitialState,
  type AgentEvent,
  type AgentEventType,
  type AgentMode,
  type NexusState,
  type RunStatus,
} from "./types";

/**
 * Sections 6 + 7 — run lifecycle: durable checkpoints after every super-step,
 * event journal (astream_events equivalent), interrupts with Command(resume=…)
 * semantics and git-like branch/time-travel from any checkpoint.
 */

const PERSISTED_EXCLUDE: AgentEventType[] = ["answer.delta", "node.enter"];
const inflight = new Map<string, Promise<void>>();

export interface StartRunInput {
  input: string;
  mode?: AgentMode;
  userId?: string;
  threadId?: string;
  title?: string;
}

function emitFactory(runId: string) {
  return (type: AgentEventType, init: { title: string; detail?: string; node?: string; level?: AgentEvent["level"]; payload?: Record<string, unknown> | null }): AgentEvent => {
    const event = publish(runId, type, init);
    if (!PERSISTED_EXCLUDE.includes(type)) {
      const payload = init.payload ?? null;
      const nodeName = init.node ?? (payload && typeof payload.node === "string" ? payload.node : null);
      db.insert(runEvents)
        .values({
          runId,
          seq: event.seq,
          type,
          node: nodeName,
          level: event.level,
          title: event.title.slice(0, 400),
          detail: event.detail?.slice(0, 6000) ?? null,
          payload: event.payload ?? null,
        })
        .catch(() => undefined);
    }
    return event;
  };
}

async function persistCheckpoint(runId: string, state: NexusState, node: string): Promise<void> {
  const last = await db.select({ seq: checkpoints.seq }).from(checkpoints).where(eq(checkpoints.runId, runId)).orderBy(desc(checkpoints.seq)).limit(1);
  const seq = (last[0]?.seq ?? 0) + 1;
  await db.insert(checkpoints).values({
    runId,
    seq,
    node,
    branch: "main",
    durability: "sync",
    state: state as unknown as Record<string, unknown>,
    pendingWrites: state.plan.filter((p) => p.status === "running").map((p) => ({ stepId: p.id, node })),
    tokensUsed: state.tokens.total,
  });
  // The full state blob is heavy (~15KB/run). The authoritative state lives in
  // the checkpoints table (per node); here we persist a slim projection so the
  // dashboard stays fast and the row stays small.
  const slim: Record<string, unknown> = {
    v: 2,
    node,
    mode: state.mode,
    intent: state.intent,
    complexity: state.complexity,
    steps: state.steps,
    llmCalls: state.llmCalls,
    confidence: state.confidence,
    riskLevel: state.riskLevel,
    tokens: state.tokens,
    costUsd: Number(state.costUsd.toFixed(6)),
    plan: state.plan.map((p) => ({ id: p.id, title: p.title, tool: p.tool, status: p.status })),
    securityFlags: state.securityFlags,
    approvals: state.approvals,
    interrupt: state.interrupt,
    corrections: state.corrections,
    nodeTrace: state.nodeTrace.slice(-24),
    observations: state.observations.slice(-12),
  };
  await db
    .update(runs)
    .set({
      currentNode: node,
      steps: state.steps,
      tokensUsed: state.tokens.total,
      promptTokens: state.tokens.prompt,
      completionTokens: state.tokens.completion,
      costUsd: Number(state.costUsd.toFixed(6)),
      llmCalls: state.llmCalls,
      confidence: Number(state.confidence.toFixed(3)),
      riskLevel: state.riskLevel,
      plan: state.plan as unknown as Array<Record<string, unknown>>,
      securityFlags: state.securityFlags as unknown as Array<Record<string, unknown>>,
      state: slim,
      updatedAt: new Date(),
    })
    .where(eq(runs.id, runId));
}

async function finalizeRun(runId: string, state: NexusState, status: RunStatus, error?: string): Promise<void> {
  const latency = Date.now() - state.startedAt;
  await db
    .update(runs)
    .set({
      status,
      answer: state.answer ?? null,
      confidence: Number(state.confidence.toFixed(3)),
      tokensUsed: state.tokens.total,
      promptTokens: state.tokens.prompt,
      completionTokens: state.tokens.completion,
      costUsd: Number(state.costUsd.toFixed(6)),
      latencyMs: latency,
      llmCalls: state.llmCalls,
      steps: state.steps,
      plan: state.plan as unknown as Array<Record<string, unknown>>,
      securityFlags: state.securityFlags as unknown as Array<Record<string, unknown>>,
      interruptPayload: (state.interrupt ?? null) as unknown as Record<string, unknown> | null,
      state: state as unknown as Record<string, unknown>,
      error: error ?? null,
      updatedAt: new Date(),
      finishedAt: status === "running" || status === "awaiting_approval" ? null : new Date(),
    })
    .where(eq(runs.id, runId));

  if (status === "awaiting_approval") {
    publish(runId, "interrupt", { title: "التشغيل بانتظار موافقة بشرية", level: "warn", payload: { interrupt: state.interrupt } });
    closeChannel(runId);
    return;
  }

  publish(runId, status === "completed" ? "run.completed" : "run.failed", {
    title: status === "completed" ? `اكتمل التشغيل في ${latency}ms` : `فشل التشغيل: ${error ?? "سبب غير معروف"}`,
    level: status === "completed" ? "success" : "error",
    payload: { latencyMs: latency, tokens: state.tokens.total, costUsd: state.costUsd, confidence: state.confidence },
  });

  if (status === "completed") {
    try {
      const cfg = await getSettings();
      semanticCache.store(
        state.task,
        state.mode,
        `${cfg.primaryModel}|${cfg.fallbackModel}`,
        state.answer ?? "",
        state.confidence,
        cfg.primaryModel,
        state.toolResults.map((t) => t.tool),
      );
    } catch {
      /* cache is best-effort */
    }
    await remember(`مهمة منجزة (${state.mode}): ${state.task.slice(0, 240)} → خلاصة: ${(state.answer ?? "").slice(0, 320)}`, {
      scope: "recall",
      kind: "episode",
      userId: state.userId,
      source: `run:${runId}`,
      confidence: Math.max(0.5, state.confidence),
    });
    await recordAudit({
      runId,
      actor: "nexus-orchestrator",
      action: "run_completed",
      category: "governance",
      input: state.task.slice(0, 600),
      output: (state.answer ?? "").slice(0, 1200),
      reasoning: `مسار العقد: ${state.nodeTrace.map((n) => n.node).join(" → ")}`,
      confidence: state.confidence,
      tools: state.toolResults.map((t) => t.tool),
      stateAfter: { tokens: state.tokens.total, costUsd: state.costUsd, steps: state.steps },
    });
  }
  closeChannel(runId);
}

async function executeGraph(runId: string, state: NexusState, startNode?: string): Promise<void> {
  const settings = await getSettings();
  const controller = new AbortController();
  const emit = emitFactory(runId);
  let degradedReported = false;

  try {
    const result = await GRAPH.invoke(
      {
        settings,
        emit,
        checkpoint: async (node) => persistCheckpoint(runId, state, node),
        account: (usage, model, costUsd) => {
          state.tokens.prompt += usage.prompt;
          state.tokens.completion += usage.completion;
          state.tokens.total += (usage as { total?: number }).total ?? usage.prompt + usage.completion;
          state.costUsd += costUsd;
          // Transparent degradation: a failed Groq key pool must never be silent.
          if (model && model.includes("degraded") && !degradedReported) {
            degradedReported = true;
            emit("breaker.state", {
              title: "تدهور: تعذّر استخدام مفاتيح Groq — تحويل تلقائي إلى محرك المحاكاة",
              detail: `${model} — افحص «الإعدادات ← تشخيص الاتصال» لرؤية سبب الرفض الحقيقي من Groq (401/404/429/شبكة).`,
              level: "error",
              payload: { model, hint: "/api/diagnose?live=1" },
            });
          }
        },
        signal: controller.signal,
      },
      state,
      {
        startNode,
        maxNodes: 40,
        onNode: async (node) => {
          emit("node.enter", { title: `▶ ${NODE_LABELS[node] ?? node}`, level: "info", node, payload: { node } });
          await db.update(runs).set({ currentNode: node, updatedAt: new Date() }).where(eq(runs.id, runId));
        },
      },
    );

    const finalState = result.state;
    if (finalState.status === "awaiting_approval") {
      await finalizeRun(runId, finalState, "awaiting_approval");
      return;
    }
    if (finalState.status === "cancelled") {
      await finalizeRun(runId, finalState, "cancelled", finalState.error);
      return;
    }
    finalState.status = "completed";
    await finalizeRun(runId, finalState, finalState.answer ? "completed" : "failed", finalState.answer ? undefined : "لم تُنتج الاستجابة النهائية");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.status = "failed";
    state.error = message;
    emit("run.failed", { title: `استثناء في الرسم البياني: ${message}`, level: "error", payload: { message } });
    await recordAudit({ runId, actor: "nexus-orchestrator", action: "run_exception", category: "system", input: state.task.slice(0, 400), output: message, reasoning: "فشل غير متوقع في تنفيذ العقد — حُفظت نقطة التفتيش الأخيرة للاستئناف", confidence: 0.1 });
    await finalizeRun(runId, state, "failed", message);
  }
}

export async function startRun(input: StartRunInput): Promise<{ runId: string; threadId: string }> {
  await bootstrap();
  const settings = await getSettings();
  const threadId = input.threadId ?? crypto.randomUUID();
  const userId = input.userId ?? "operator";
  const mode = input.mode ?? "auto";
  const task = input.input?.trim() ?? "";
  if (!task) throw new Error("لا يمكن بدء تشغيل بمهمة فارغة");

  const [run] = await db
    .insert(runs)
    .values({
      threadId,
      userId,
      title: input.title ?? task.slice(0, 90),
      input: task,
      status: "running",
      mode,
      currentNode: "secure_input",
    })
    .returning({ id: runs.id });

  const state = createInitialState({ runId: run.id, threadId, userId, task, mode });

  // Response cache: identical/near-identical questions resolve instantly
  // without a model round-trip (enterprise agents get asked the same thing a lot).
  const cfg = await getSettings();
  const modelChain = `${cfg.primaryModel}|${cfg.fallbackModel}`;
  const cached = semanticCache.lookup(task, mode, modelChain);
  if (cached) {
    state.answer = cached.answer;
    state.confidence = cached.confidence;
    state.tokens = { prompt: 0, completion: 0, total: 0 };
    state.costUsd = 0;
    state.status = "completed";
    publish(run.id, "run.started", {
      title: `بدء تشغيل ${run.id.slice(0, 8)} — من ذاكرة الإجابات (cache hit)`,
      detail: task.slice(0, 300),
      level: "info",
      payload: { runId: run.id, threadId, mode, cacheHit: true, cachedModel: cached.model },
    });
    publish(run.id, "llm.response", {
      title: "إجابة من ذاكرة الإجابات — بلا نداء نموذج",
      detail: `طابق ${(cached.confidence * 100).toFixed(0)}% · ${cached.model} · استُخدم قبل ${cached.hits} مرة`,
      level: "success",
      payload: { cached: true, confidence: cached.confidence },
    });
    publish(run.id, "run.completed", {
      title: "اكتمل التشغيل من الذاكرة المؤقتة (0 رمز، 0 تكلفة)",
      level: "success",
      payload: { cacheHit: true },
    });
    await db
      .update(runs)
      .set({
        status: "completed",
        answer: cached.answer,
        confidence: cached.confidence,
        latencyMs: Date.now() - state.startedAt,
        llmCalls: 0,
        steps: 0,
        state: { v: 2, cached: true, confidence: cached.confidence } as unknown as Record<string, unknown>,
        updatedAt: new Date(),
        finishedAt: new Date(),
      })
      .where(eq(runs.id, run.id));
    await recordAudit({
      runId: run.id,
      actor: "response-cache",
      action: "cache_hit",
      category: "system",
      input: task.slice(0, 600),
      output: cached.answer.slice(0, 600),
      reasoning: `إجابة مطابقة من ذاكرة الإجابات (نموذج ${cached.model}، ثقة ${cached.confidence.toFixed(2)}) — وُفر نداء النموذج.`,
      confidence: cached.confidence,
    });
    closeChannel(run.id);
    return { runId: run.id, threadId };
  }

  // thread history → short-term memory layer
  const history = await db
    .select({ title: runs.title, answer: runs.answer })
    .from(runs)
    .where(and(eq(runs.threadId, threadId), ne(runs.id, run.id)))
    .orderBy(desc(runs.createdAt))
    .limit(4);
  state.history = history
    .map((h) => `- مهمة سابقة: ${h.title}${h.answer ? ` → ${h.answer.slice(0, 200)}` : ""}`)
    .join("\n");

  publish(run.id, "run.started", {
    title: `بدء تشغيل ${run.id.slice(0, 8)} — وضع ${mode}`,
    detail: task.slice(0, 300),
    level: "info",
    payload: { runId: run.id, threadId, mode, contextBudget: settings.contextBudget, maxSteps: settings.maxSteps },
  });

  const promise = executeGraph(run.id, state).finally(() => {
    inflight.delete(run.id);
  });
  inflight.set(run.id, promise);
  return { runId: run.id, threadId };
}

export interface ResumeInput {
  decision: "approve" | "deny" | "edit";
  note?: string;
  args?: Record<string, unknown>;
  decidedBy?: string;
}

/** Command(resume=…) — continues the interrupted graph from its checkpoint. */
export async function resumeRun(runId: string, input: ResumeInput): Promise<{ ok: boolean; resumed: boolean; toolResult?: string }> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) throw new Error("التشغيل غير موجود");
  await ensureSeq(runId);
  if (run.status !== "awaiting_approval") throw new Error(`التشغيل ليس بانتظار موافقة (الحالة: ${run.status})`);
  // The authoritative state for a resume comes from the latest checkpoint
  // (it holds the complete NexusState); the slim projection is the fallback.
  const [cp] = await db
    .select()
    .from(checkpoints)
    .where(eq(checkpoints.runId, runId))
    .orderBy(desc(checkpoints.seq))
    .limit(1);
  const state = (cp ? (cp.state as unknown as NexusState) : null) ?? ((run.state as unknown as NexusState) ?? null);
  const interrupt = (run.interruptPayload as unknown as NexusState["interrupt"]) ?? state?.interrupt ?? null;
  if (!state || !interrupt) throw new Error("تعذّر استعادة حالة المقاطعة من نقطة التفinant");

  const stepId = interrupt.stepId;
  const toolCallId = interrupt.toolCallId;
  const decidedBy = input.decidedBy ?? "operator";

  state.approvals = { ...state.approvals, [stepId ?? "unknown"]: input.decision === "deny" ? "denied" : input.decision === "edit" ? "edited" : "approved" };
  if (input.decision === "edit" && input.args && stepId) {
    const step = state.plan.find((p) => p.id === stepId);
    if (step) step.args = input.args;
  }

  await db
    .update(toolCalls)
    .set({ decision: input.decision, decidedBy, status: input.decision === "deny" ? "denied" : "approved" })
    .where(eq(toolCalls.id, toolCallId ?? ""));

  publish(runId, "resume", {
    title: `استئناف من نقطة المقاطعة — القرار: ${input.decision}`,
    detail: input.note ?? undefined,
    level: input.decision === "deny" ? "warn" : "success",
    payload: { decision: input.decision, stepId, toolCallId, decidedBy, resumeNode: interrupt.resumeNode ?? "execute" },
  });

  await recordAudit({
    runId,
    actor: `human:${decidedBy}`,
    action: `resume_${input.decision}`,
    category: "governance",
    input: JSON.stringify(interrupt.args ?? {}).slice(0, 600),
    output: input.decision,
    reasoning: input.note || "قرار مراجعة بشرية على أداة ضمن مصفوفة المخاطر",
    confidence: 1,
    tools: interrupt.tool ? [interrupt.tool] : [],
    userConsent: input.decision === "deny" ? "denied" : "granted",
  });

  state.status = "running";
  state.interrupt = null;
  state.startedAt = Date.now();
  await db.update(runs).set({ status: "running", interruptPayload: null, state: state as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(runs.id, runId));

  // Optimised path: an approval executes the gated tool immediately so the
  // human sees the concrete effect, then the graph resumes from `verify`.
  if (input.decision !== "deny" && interrupt.tool && TOOL_MAP.has(interrupt.tool)) {
    const settings = await getSettings();
    const args = (input.decision === "edit" && input.args) || (interrupt.args ?? {});
    const { result, latencyMs } = await executeTool(interrupt.tool, args, { state, settings, runId });
    const filtered = codeFilterToolOutput(result.text, 2400);
    const step = state.plan.find((p) => p.id === stepId);
    if (step) {
      step.status = result.ok ? "done" : "failed";
      step.result = filtered.slice(0, 600);
    }
    state.observations.push(`[${stepId} ← ${interrupt.tool} | موافقة بشرية] ${filtered.slice(0, 900)}`);
    state.toolResults.push({ tool: interrupt.tool, ok: result.ok, text: filtered, data: result.data, provenance: result.provenance ?? "trusted", tokens: 0, latencyMs, sandbox: "gvisor" });
    state.steps += 1;
    await db
      .update(toolCalls)
      .set({ status: result.ok ? "success" : "failed", result: { text: filtered.slice(0, 3000) }, latencyMs, decidedBy, args })
      .where(eq(toolCalls.id, toolCallId ?? ""));
    publish(runId, "tool.result", {
      title: `${result.ok ? "نجحت" : "فشلت"} ${interrupt.tool} بعد الموافقة البشرية (${latencyMs}ms)`,
      detail: filtered.slice(0, 900),
      level: result.ok ? "success" : "error",
      payload: { tool: interrupt.tool, ok: result.ok, approvedBy: decidedBy },
    });
    await recordAudit({
      runId,
      actor: `tool:${interrupt.tool}`,
      action: result.ok ? "tool_success_after_approval" : "tool_failure_after_approval",
      category: "tool",
      input: JSON.stringify(args).slice(0, 600),
      output: filtered.slice(0, 900),
      reasoning: "أداة عالية الخطورة نُفّذت بعد موافقة بشرية صريحة (Rule of Two: أُسقطت رجل التغيير التلقائي)",
      confidence: result.ok ? 0.85 : 0.3,
      tools: [interrupt.tool],
      userConsent: "granted",
    });
    void executeGraph(runId, state, "verify");
    return { ok: true, resumed: true, toolResult: filtered.slice(0, 900) };
  }

  void executeGraph(runId, state, interrupt.resumeNode ?? "execute");
  return { ok: true, resumed: true };
}

/** Git-like branching / time-travel from any checkpoint (Section 6.5). */
export async function branchFromCheckpoint(checkpointId: string, overrides?: { task?: string; mode?: AgentMode }): Promise<{ runId: string; fromSeq: number }> {
  const [cp] = await db.select().from(checkpoints).where(eq(checkpoints.id, checkpointId)).limit(1);
  if (!cp) throw new Error("نقطة التفتيش غير موجودة");
  const baseState = cp.state as unknown as NexusState;
  const [run] = await db
    .insert(runs)
    .values({
      threadId: baseState.threadId,
      userId: baseState.userId,
      title: `فرع زمني من ${cp.node}#${cp.seq}`,
      input: overrides?.task ?? baseState.task,
      status: "running",
      mode: overrides?.mode ?? baseState.mode,
      currentNode: cp.node,
    })
    .returning({ id: runs.id });

  const state: NexusState = {
    ...baseState,
    runId: run.id,
    task: overrides?.task ?? baseState.task,
    mode: overrides?.mode ?? baseState.mode,
    status: "running",
    interrupt: null,
    startedAt: Date.now(),
    nodeTrace: [],
  };

  await db.insert(checkpoints).values({
    runId: run.id,
    seq: 1,
    node: cp.node,
    parentId: cp.id,
    branch: `branch-${run.id.slice(0, 6)}`,
    durability: "sync",
    state: state as unknown as Record<string, unknown>,
    pendingWrites: [],
    tokensUsed: state.tokens.total,
  });

  publish(run.id, "checkpoint.saved", {
    title: `تفريع زمني من العقدة ${cp.node} (نقطة #${cp.seq})`,
    detail: "استئناف من سجل الأحداث دون إعادة دفع تكلفة الخطوات 1..n المنجزة",
    level: "success",
    payload: { fromRun: cp.runId, fromSeq: cp.seq, branch: run.id },
  });
  await recordAudit({
    runId: run.id,
    actor: "nexus-orchestrator",
    action: "branch_from_checkpoint",
    category: "system",
    input: `${cp.runId}#${cp.seq} @ ${cp.node}`,
    output: run.id,
    reasoning: "تفريع شبيه بـ git للسفر الزمني وتصحيح الأخطاء دون إعادة تنفيذ الخطوات المنجزة",
    confidence: 0.9,
  });

  void executeGraph(run.id, state, cp.node);
  return { runId: run.id, fromSeq: cp.seq };
}

export async function cancelRun(runId: string): Promise<void> {
  await db.update(runs).set({ status: "cancelled", updatedAt: new Date(), finishedAt: new Date() }).where(eq(runs.id, runId));
  publish(runId, "run.failed", { title: "أُلغي التشغيل بواسطة المشغل", level: "warn" });
  closeChannel(runId);
}

export async function listRuns(limit = 40) {
  await bootstrap();
  return db
    .select({
      id: runs.id,
      title: runs.title,
      status: runs.status,
      mode: runs.mode,
      confidence: runs.confidence,
      tokensUsed: runs.tokensUsed,
      costUsd: runs.costUsd,
      latencyMs: runs.latencyMs,
      steps: runs.steps,
      riskLevel: runs.riskLevel,
      createdAt: runs.createdAt,
      threadId: runs.threadId,
      answerPreview: sql<string | null>`left(coalesce(${runs.answer}, ''), 320)`,
    })
    .from(runs)
    .orderBy(desc(runs.createdAt))
    .limit(limit);
}

export interface ThreadSummary {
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
  lastAnswer: string | null;
}

/** Conversations = runs grouped by thread_id (Section 8.1 "recall" tier). */
export async function listThreads(limit = 50): Promise<ThreadSummary[]> {
  await bootstrap();
  const rows = (
    await db.execute(sql`
      select thread_id,
             (array_agg(title order by created_at asc))[1] as title,
             count(*)::int as turns,
             (array_agg(status order by created_at desc))[1] as last_status,
             (array_agg(id order by created_at desc))[1] as last_run_id,
             max(created_at) as last_activity,
             coalesce(sum(tokens_used),0)::int as tokens,
             coalesce(round(sum(cost_usd)::numeric,6),0)::text as cost_usd,
             coalesce(round(avg(confidence)::numeric,3),0)::text as avg_confidence,
             bool_or(status = 'awaiting_approval') as awaiting,
             (array_agg(left(coalesce(answer,''), 320) order by created_at desc))[1] as last_answer
      from runs
      group by thread_id
      order by max(created_at) desc
      limit ${limit}
    `)
  ).rows as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    threadId: String(r.thread_id),
    title: String(r.title ?? "محادثة"),
    turns: Number(r.turns ?? 0),
    lastStatus: String(r.last_status ?? "completed"),
    lastRunId: String(r.last_run_id ?? ""),
    lastActivity: new Date(String(r.last_activity)).toISOString(),
    tokens: Number(r.tokens ?? 0),
    costUsd: Number(r.cost_usd ?? 0),
    avgConfidence: Number(r.avg_confidence ?? 0),
    awaiting: Boolean(r.awaiting),
    lastAnswer: r.last_answer ? String(r.last_answer) : null,
  }));
}

export async function getRun(runId: string) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) return null;
  const events = await db
    .select({
      seq: runEvents.seq,
      type: runEvents.type,
      node: runEvents.node,
      level: runEvents.level,
      title: runEvents.title,
      detail: runEvents.detail,
      payload: runEvents.payload,
      createdAt: runEvents.createdAt,
    })
    .from(runEvents)
    .where(eq(runEvents.runId, runId))
    .orderBy(sql`${runEvents.seq} asc`)
    .limit(400);
  const tools = await db.select().from(toolCalls).where(eq(toolCalls.runId, runId));
  const cps = await db.select().from(checkpoints).where(eq(checkpoints.runId, runId)).orderBy(desc(checkpoints.seq)).limit(50);
  return { run, events, tools, checkpoints: cps };
}

export function isRunning(runId: string): boolean {
  return inflight.has(runId);
}

export async function ensureSeq(runId: string): Promise<void> {
  const rows = (await db.execute(sql`select coalesce(max(seq),0)::int as n from run_events where run_id = ${runId}`)).rows as Array<{ n: number }>;
  seedSeq(runId, Number(rows[0]?.n ?? 0));
}
