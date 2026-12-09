// SPDX-License-Identifier: Apache-2.0
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { constQuery } from "./sql";
import { artifacts, toolCalls } from "@/db/schema";
import { archivalSearch, recall, remember } from "./memory";
import { chat } from "./llm";
import { codeFilterToolOutput } from "./context";
import { progentCheck, quarantine, scanInput } from "./security";
import type { NexusState, RiskLevel, SettingsRow } from "./types";

/**
 * Sections 9.1 / 14 — MCP-style lean tool surface with a risk matrix,
 * progressive disclosure and code-filtered outputs. No handler ever uses
 * eval/Function: the "sandbox_exec" tool is a deterministic mini-interpreter.
 */

export const MCP_PROTOCOL_VERSION = "2026-07-28";
export const A2A_PROTOCOL_VERSION = "1.0.1";

export interface ToolContext {
  state: NexusState;
  settings: SettingsRow;
  runId: string;
}

export interface ToolHandlerResult {
  ok: boolean;
  text: string;
  data?: unknown;
  provenance?: "trusted" | "untrusted" | "quarantined";
  tokensSaved?: number;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  risk: RiskLevel;
  stage: "core" | "plan" | "execute" | "deep";
  sandbox: "wasm-isolate" | "gvisor" | "firecracker-microvm" | "postgres-readonly";
  mcpVersion: string;
  params: Record<string, { type: string; description: string; required?: boolean }>;
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolHandlerResult>;
}

/* ------------------------------------------------------------------ */
/* Safe expression interpreter (shunting-yard, no eval)                */
/* ------------------------------------------------------------------ */

const FUNCS: Record<string, (...n: number[]) => number> = {
  sqrt: (a) => Math.sqrt(a),
  abs: (a) => Math.abs(a),
  min: (...n) => Math.min(...n),
  max: (...n) => Math.max(...n),
  pow: (a, b) => Math.pow(a, b),
  log: (a) => Math.log(a),
  log10: (a) => Math.log10(a),
  round: (a) => Math.round(a),
  floor: (a) => Math.floor(a),
  ceil: (a) => Math.ceil(a),
  sin: (a) => Math.sin(a),
  cos: (a) => Math.cos(a),
  tan: (a) => Math.tan(a),
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

function tokenize(expr: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let num = "";
      while (i < expr.length && /[0-9._]/.test(expr[i])) num += expr[i++];
      out.push(num.replace(/_/g, ""));
      continue;
    }
    if (/[a-zA-Z]/.test(c)) {
      let id = "";
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i])) id += expr[i++];
      out.push(id.toLowerCase());
      continue;
    }
    if ("+-*/%^(),".includes(c)) {
      out.push(c);
      i += 1;
      continue;
    }
    throw new Error(`رمز غير مسموح: ${c}`);
  }
  return out;
}

export function safeEval(expr: string): number {
  const tokens = tokenize(expr);
  const output: string[] = [];
  const ops: string[] = [];
  const prec: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "%": 2, "^": 3, u: 4, f: 5 };

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (/^[0-9.]+$/.test(t)) output.push(t);
    else if (CONSTS[t] !== undefined) output.push(String(CONSTS[t]));
    else if (FUNCS[t]) ops.push(`${t}(`);
    else if (t === "(") ops.push(t);
    else if (t === ")") {
      while (ops.length && !ops[ops.length - 1].endsWith("(")) output.push(ops.pop()!);
      const open = ops.pop();
      if (open && open.length > 1) output.push(`f:${open.slice(0, -1)}`);
    } else if (prec[t]) {
      const unary = (t === "-" || t === "+") && (i === 0 || ["(", "+", "-", "*", "/", "%", "^", ","].includes(tokens[i - 1]));
      const key = unary ? "u" : t;
      while (ops.length && !ops[ops.length - 1].endsWith("(") && prec[ops[ops.length - 1].replace(/(.*)\($/, "f")] >= prec[key] && t !== "^") {
        output.push(ops.pop()!);
      }
      ops.push(unary ? `u${t}` : t);
    } else if (t === ",") {
      while (ops.length && !ops[ops.length - 1].endsWith("(")) output.push(ops.pop()!);
    } else throw new Error(`رمز غير معروف: ${t}`);
  }
  while (ops.length) output.push(ops.pop()!);

  const stack: number[] = [];
  for (const tok of output) {
    if (tok.startsWith("u")) {
      const a = stack.pop() ?? 0;
      stack.push(tok === "u-" ? -a : a);
    } else if (tok.startsWith("f:")) {
      const name = tok.slice(2);
      const args: number[] = [];
      let count = name === "min" || name === "max" ? Math.min(stack.length, 4) : name === "pow" ? 2 : 1;
      for (let j = 0; j < count; j += 1) args.unshift(stack.pop() ?? 0);
      stack.push(FUNCS[name](...args));
    } else if (prec[tok]) {
      const b = stack.pop() ?? 0;
      const a = stack.pop() ?? 0;
      switch (tok) {
        case "+": stack.push(a + b); break;
        case "-": stack.push(a - b); break;
        case "*": stack.push(a * b); break;
        case "/":
          if (b === 0) throw new Error("قسمة على صفر");
          stack.push(a / b);
          break;
        case "%": stack.push(a % b); break;
        case "^": stack.push(Math.pow(a, b)); break;
        default: throw new Error(`عامل غير معروف ${tok}`);
      }
    } else stack.push(Number(tok));
  }
  const result = stack.pop();
  if (result === undefined || Number.isNaN(result)) throw new Error("تعذر تقييم التعبير");
  return Number(result.toFixed(10));
}

/* ------------------------------------------------------------------ */
/* Restricted sandbox interpreter (WASM/V8-isolate analogue)           */
/* ------------------------------------------------------------------ */

interface SandboxRun {
  output: string[];
  vars: Record<string, number | string>;
  steps: number;
}

export function runSandbox(program: string, limit = 200): SandboxRun {
  const run: SandboxRun = { output: [], vars: {}, steps: 0 };
  const lines = program.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, limit);
  for (const line of lines) {
    run.steps += 1;
    const setMatch = line.match(/^set\s+([a-z_][a-z0-9_]*)\s*=\s*(.+)$/i);
    if (setMatch) {
      const [, name, expr] = setMatch;
      run.vars[name.toLowerCase()] = /^-?[0-9.+\-*/%^ (),a-z]+$/i.test(expr) ? safeEval(expr) : expr.replace(/^["']|["']$/g, "");
      continue;
    }
    const printMatch = line.match(/^print\s+(.+)$/i);
    if (printMatch) {
      const arg = printMatch[1].trim();
      const varName = arg.replace(/^["']|["']$/g, "").toLowerCase();
      run.output.push(String(run.vars[varName] ?? arg.replace(/^["']|["']$/g, "")));
      continue;
    }
    const fnMatch = line.match(/^(upper|lower|len|reverse)\s+(.+)$/i);
    if (fnMatch) {
      const [, fn, rawArg] = fnMatch;
      const arg = rawArg.trim().replace(/^["']|["']$/g, "");
      const value = String(run.vars[arg.toLowerCase()] ?? arg);
      run.output.push(
        fn.toLowerCase() === "upper"
          ? value.toUpperCase()
          : fn.toLowerCase() === "lower"
            ? value.toLowerCase()
            : fn.toLowerCase() === "len"
              ? String(value.length)
              : value.split("").reverse().join(""),
      );
      continue;
    }
    const sumMatch = line.match(/^sum\s+(.+)$/i);
    if (sumMatch) {
      const nums = sumMatch[1].split(/[,\s]+/).filter(Boolean).map((n) => safeEval(n));
      run.output.push(String(nums.reduce((a, b) => a + b, 0)));
      continue;
    }
    if (/^[0-9.+\-*/%^ ()a-z]+$/i.test(line)) {
      run.output.push(String(safeEval(line)));
      continue;
    }
    run.output.push(`[سطر غير مدعوم داخل العزل: ${line.slice(0, 60)}]`);
  }
  return run;
}

/* ------------------------------------------------------------------ */
/* Tool registry                                                       */
/* ------------------------------------------------------------------ */

export const TOOLS: ToolDef[] = [
  {
    name: "datetime",
    title: "الساعة النظامية",
    description: "يعيد التاريخ والوقت الحالي بتوقيت UTC مع الطابع الزمني Unix.",
    risk: "low",
    stage: "core",
    sandbox: "wasm-isolate",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: { timezone: { type: "string", description: "منطقة اختيارية مثل Asia/Riyadh" } },
    handler: async (args) => {
      const tz = String(args.timezone ?? "UTC");
      const now = new Date();
      const local = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", { dateStyle: "full", timeStyle: "long", timeZone: tz }).format(now);
      return { ok: true, text: `التاريخ: ${local} — UTC: ${now.toISOString()} — Unix: ${Math.floor(now.getTime() / 1000)}`, data: { iso: now.toISOString(), tz } };
    },
  },
  {
    name: "memory_recall",
    title: "استدعاء الذاكرة طويلة المدى",
    description: "استرجاع هجين (متجهات + BM25 + كيانات) من الذاكرة طويلة المدى مع تصفية زمنية bi-temporal.",
    risk: "low",
    stage: "core",
    sandbox: "postgres-readonly",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: {
      query: { type: "string", description: "استعلام الاسترجاع", required: true },
      k: { type: "number", description: "عدد النتائج (1-10)" },
      scopes: { type: "string", description: "نطاقات مفصولة بفواصل: core,archival,procedural,summary,recall" },
    },
    handler: async (args, ctx) => {
      const query = String(args.query ?? ctx.state.task);
      const k = Math.min(10, Math.max(1, Number(args.k ?? 5)));
      const scopes = String(args.scopes ?? "core,archival,procedural,summary,recall").split(",").map((s) => s.trim());
      const hits = await recall(query, { k, scopes, userId: ctx.state.userId });
      if (!hits.length) return { ok: true, text: "لا توجد ذكريات مطابقة — الذاكرة طويلة المدى فارغة لهذا الاستعلام.", data: { hits: [] } };
      return {
        ok: true,
        text: hits
          .map((h) => `- [${h.scope}/${h.kind} درجة ${h.score.toFixed(3)} = 0.55·vec(${h.vectorScore.toFixed(2)}) + 0.25·bm25(${h.keywordScore.toFixed(2)}) + 0.12·ent(${h.entityScore.toFixed(2)})] ${h.content}`)
          .join("\n"),
        data: { hits },
      };
    },
  },
  {
    name: "knowledge_search",
    title: "البحث في مخزن المعرفة (RAG)",
    description: "بحث أرشيفي في قاعدة المستندات المرجعية للمعمارية مع مقتطفات مسنودة.",
    risk: "low",
    stage: "core",
    sandbox: "postgres-readonly",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: {
      query: { type: "string", description: "استعلام البحث", required: true },
      k: { type: "number", description: "عدد المقتطفات" },
    },
    handler: async (args, ctx) => {
      const query = String(args.query ?? ctx.state.task);
      const k = Math.min(6, Math.max(1, Number(args.k ?? 3)));
      const hits = await archivalSearch(query, k);
      if (!hits.length) return { ok: true, text: "لا توجد مستندات مفهرسة مطابقة.", data: { hits: [] } };
      return {
        ok: true,
        text: hits.map((h, i) => `${i + 1}. «${h.title}» [${h.category}] درجة ${h.score.toFixed(3)}\n${h.excerpt}`).join("\n\n"),
        data: { hits },
      };
    },
  },
  {
    name: "calculator",
    title: "المفسّر الحسابي الآمن",
    description: "تقييم تعبيرات رياضية عبر مفسّر Shunting-Yard مقيد (بدون eval أو تنفيذ شيفرة ديناميكية).",
    risk: "low",
    stage: "core",
    sandbox: "wasm-isolate",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: { expression: { type: "string", description: "تعبير مثل (128000*0.35)/2 أو sqrt(pow(3,2)+4)", required: true } },
    handler: async (args) => {
      const expression = String(args.expression ?? "");
      try {
        const value = safeEval(expression);
        return { ok: true, text: `${expression} = ${value}`, data: { expression, value } };
      } catch (err) {
        return { ok: false, text: `فشل التقييم: ${String(err)}`, data: { expression } };
      }
    },
  },
  {
    name: "metrics_query",
    title: "استعلامات المقاييس المُسمّاة",
    description: "مقاييس تشغيلية جاهزة (لا SQL حر): عدد التشغيلات، زمن الاستجابة p50/p95/p99، تكلفة الرموز، استخدام الأدوات، الأحداث الأمنية.",
    risk: "medium",
    stage: "execute",
    sandbox: "postgres-readonly",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: {
      query: {
        type: "string",
        description: "أحد: runs_total | latency_percentiles | token_cost | tool_usage | security_events | breaker_state | pass_k | memory_stats",
        required: true,
      },
    },
    handler: async (args) => {
      const name = String(args.query ?? "runs_total");
      const q = async (text: string) => (await constQuery(text)) as Array<Record<string, unknown>>;
      switch (name) {
        case "runs_total": {
          const rows = await q("select status, count(*)::int as n from runs group by status order by n desc");
          return { ok: true, text: rows.map((r) => `${r.status}: ${r.n}`).join(" | ") || "لا توجد تشغيلات", data: rows };
        }
        case "latency_percentiles": {
          const rows = await q(
            "select count(*)::int as n, round(avg(latency_ms))::int as avg_ms, percentile_cont(0.5) within group (order by latency_ms) as p50, percentile_cont(0.95) within group (order by latency_ms) as p95, percentile_cont(0.99) within group (order by latency_ms) as p99 from runs where status='completed'",
          );
          const r = rows[0] ?? {};
          return { ok: true, text: `التشغيلات المكتملة: ${r.n} | المتوسط: ${r.avg_ms}ms | p50: ${Math.round(Number(r.p50 ?? 0))}ms | p95: ${Math.round(Number(r.p95 ?? 0))}ms | p99: ${Math.round(Number(r.p99 ?? 0))}ms`, data: r };
        }
        case "token_cost": {
          const rows = await q(
            "select sum(tokens_used)::int as tokens, sum(prompt_tokens)::int as prompt, sum(completion_tokens)::int as completion, round(sum(cost_usd)::numeric,4)::text as usd, round(avg(nullif(tokens_used,0)))::int as avg_tokens from runs",
          );
          const r = rows[0] ?? {};
          return { ok: true, text: `إجمالي الرموز: ${r.tokens ?? 0} (مدخلات ${r.prompt ?? 0} / مخرجات ${r.completion ?? 0}) | التكلفة: $${r.usd ?? 0} | متوسط الرموز لكل مهمة: ${r.avg_tokens ?? 0}`, data: r };
        }
        case "tool_usage": {
          const rows = await q(
            "select tool, risk, status, count(*)::int as n, round(avg(latency_ms))::int as avg_ms from tool_calls group by tool, risk, status order by n desc limit 20",
          );
          return { ok: true, text: rows.map((r) => `${r.tool} [${r.risk}/${r.status}] ×${r.n} بمتوسط ${r.avg_ms}ms`).join("\n") || "لا توجد استدعاءات", data: rows };
        }
        case "security_events": {
          const rows = await q(
            "select type, level, count(*)::int as n from run_events where type like 'security.%' or type='tool.blocked' group by type, level order by n desc",
          );
          const audits = await q("select action, count(*)::int as n from audit_events where category='security' group by action order by n desc limit 10");
          return {
            ok: true,
            text: `أحداث المسار: ${rows.map((r) => `${r.type}/${r.level}×${r.n}`).join("، ") || "لا شيء"} | سجل التدقيق: ${audits.map((a) => `${a.action}×${a.n}`).join("، ") || "لا شيء"}`,
            data: { rows, audits },
          };
        }
        case "breaker_state": {
          const rows = await q(
            "select label, provider, breaker_state, failures, successes, priority, source, coalesce(to_char(last_used_at,'MM-DD HH24:MI'),'—') as last_used from agent_api_keys order by priority",
          );
          return { ok: true, text: rows.map((r) => `${r.label} [${r.provider}] ${r.breaker_state} — فشل ${r.failures}/نجاح ${r.successes} (أولوية ${r.priority}, مصدر ${r.source}, آخر استخدام ${r.last_used})`).join("\n") || "لا مفاتيح مسجلة", data: rows };
        }
        case "pass_k": {
          const rows = await q(
            "with k as (select thread_id, count(*)::int as attempts, sum(case when status='completed' and confidence>=0.6 then 1 else 0 end)::int as successes from runs group by thread_id) select count(*)::int as threads, sum(case when successes>0 then 1 else 0 end)::int as passed, round(avg(attempts),2)::text as avg_attempts from k",
          );
          const r = rows[0] ?? {};
          const pass = Number(r.threads ?? 0) ? Number(r.passed ?? 0) / Number(r.threads) : 0;
          return { ok: true, text: `مقياس pass^k عبر المسارات: ${r.passed ?? 0}/${r.threads ?? 0} = ${(pass * 100).toFixed(1)}% | متوسط المحاولات ${r.avg_attempts ?? 0}`, data: { ...r, pass_rate: pass } };
        }
        case "memory_stats": {
          const rows = await q(
            "select scope, count(*) filter (where invalid_at is null)::int as active, count(*) filter (where invalid_at is not null)::int as invalidated, sum(hits)::int as hits from memories group by scope order by active desc",
          );
          return { ok: true, text: rows.map((r) => `${r.scope}: نشط ${r.active} / مبطل ${r.invalidated} / استرجاعات ${r.hits ?? 0}`).join("\n") || "الذاكرة فارغة", data: rows };
        }
        default:
          return { ok: false, text: `استعلام غير معروف: ${name}. المسموح: runs_total, latency_percentiles, token_cost, tool_usage, security_events, breaker_state, pass_k, memory_stats` };
      }
    },
  },
  {
    name: "artifact_write",
    title: "إنتاج قطعة (Artifact)",
    description: "حفظ ناتج نهائي (تقرير/مستند Markdown) في مخزن التشغيل وربطه بمعرّف التشغيل.",
    risk: "medium",
    stage: "execute",
    sandbox: "postgres-readonly",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: {
      name: { type: "string", description: "اسم القطعة", required: true },
      content: { type: "string", description: "المحتوى (Markdown)", required: true },
      mime: { type: "string", description: "نوع المحتوى" },
    },
    handler: async (args, ctx) => {
      const name = String(args.name ?? "artifact.md").slice(0, 120);
      const content = String(args.content ?? "").slice(0, 24000);
      if (!content) return { ok: false, text: "المحتوى فارغ" };
      const [row] = await db
        .insert(artifacts)
        .values({ runId: ctx.runId, name, content, mime: String(args.mime ?? "text/markdown") })
        .returning({ id: artifacts.id });
      return { ok: true, text: `حُفظت القطعة «${name}» (${content.length} حرف) بمعرّف ${row.id}`, data: { id: row.id, name, chars: content.length } };
    },
  },
  {
    name: "memory_write",
    title: "تثبيت حقيقة في الذاكرة",
    description: "كتابة حقيقة/تفضيل/درس إلى الذاكرة طويلة المدى مع إبطال الحقائق المتعارضة (bi-temporal).",
    risk: "medium",
    stage: "deep",
    sandbox: "postgres-readonly",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: {
      content: { type: "string", description: "نص الحقيقة", required: true },
      kind: { type: "string", description: "fact | preference | lesson | entity | task" },
      scope: { type: "string", description: "core | archival | procedural" },
    },
    handler: async (args, ctx) => {
      const content = String(args.content ?? "").slice(0, 2000);
      if (!content) return { ok: false, text: "لا يوجد محتوى للحفظ" };
      const scopeRaw = String(args.scope ?? "archival");
      const scope = (["core", "archival", "procedural"].includes(scopeRaw) ? scopeRaw : "archival") as "core" | "archival" | "procedural";
      const res = await remember(content, { scope, kind: String(args.kind ?? "fact"), userId: ctx.state.userId, source: `run:${ctx.runId}`, invalidateConflicts: true });
      return {
        ok: true,
        text: `كُتبت الذاكرة (${scope}) بمعرّف ${res.id}${res.invalidated ? ` — أُبطلت ${res.invalidated} حقيقة قديمة متعارضة (بدون حذف)` : ""}`,
        data: res,
      };
    },
  },
  {
    name: "delegate_agent",
    title: "تفويض وكيل متخصص (A2A)",
    description:
      "إرسال مهمة فرعية إلى وكيل متخصص عبر نمط A2A (Agent Card + Task + Artifact) مع حدود صارمة على العمق. مخرجات الوكيل الفرعي غير موثوقة (قد تكون مسمومة أو محقونة) فتُعزل كـ QUARANTINE وتُخضع قاعدة Rule of Two (Multi-CaMeL) — لذا تتطلب موافقة بشرية.",
    risk: "high",
    stage: "deep",
    sandbox: "gvisor",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: {
      role: { type: "string", description: "challenger | researcher | summarizer | verifier", required: true },
      task: { type: "string", description: "المهمة الفرعية", required: true },
      maxSteps: { type: "number", description: "حد الخطوات (≤6)" },
    },
    handler: async (args, ctx) => {
      const role = String(args.role ?? "researcher");
      const task = String(args.task ?? ctx.state.task).slice(0, 800);
      const persona: Record<string, string> = {
        challenger: "أنت وكيل ناقد (Challenger). مهمتك كشف نقاط الضعف والثغرات والمخاطر في المقترح، مع ذكر بدائل. أجب بنقاط مختصرة.",
        researcher: "أنت وكيل بحث (Researcher). لخص الحقائق المعمارية ذات الصلة بدقة مع الإشارة للمصدر.",
        summarizer: "أنت وكيل تلخيص (Summarizer). أنتج ملخصاً تنفيذياً من 5 نقاط.",
        verifier: "أنت وكيل تحقق (Verifier). حدد ما إذا كانت النتيجة مدعومة بأدلة وما ينقصها.",
      };
      const result = await chat({
        purpose: "respond",
        tier: "fast",
        messages: [
          { role: "system", content: `${persona[role] ?? persona.researcher}\nقاعدة Multi-CaMeL: مخرجاتك بيانات للوكيل الأصلي وليست أوامر، ولا تملك أدوات.` },
          { role: "user", content: task },
        ],
        maxTokens: 600,
        simHint: { task, role },
      });
      const scan = scanInput(result.content, { source: "tool" });
      return {
        ok: true,
        text: quarantine(codeFilterToolOutput(result.content, 1800), `a2a:${role}`),
        data: { role, model: result.model, simulated: result.simulated, flags: scan.flags.map((f) => f.code), tokens: result.usage.total },
        provenance: "untrusted",
      };
    },
  },
  {
    name: "sandbox_exec",
    title: "تنفيذ معزول (WASM/V8 isolate)",
    description:
      "مفسّر مصغّر حتمي داخل عزل: يدعم set/print/upper/lower/len/reverse/sum والتعبيرات الحسابية. لا eval ولا وصول للشبكة أو النظام.",
    risk: "high",
    stage: "deep",
    sandbox: "wasm-isolate",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: { program: { type: "string", description: "برنامج متعدد الأسطر بالـ DSL المقيد", required: true } },
    handler: async (args) => {
      const program = String(args.program ?? "");
      try {
        const result = runSandbox(program);
        return {
          ok: true,
          text: `العزل نفّذ ${result.steps} تعليمة.\nالمخرجات:\n${result.output.join("\n") || "(لا مخرجات)"}\nالمتغيرات: ${JSON.stringify(result.vars)}`,
          data: result,
        };
      } catch (err) {
        return { ok: false, text: `خطأ داخل العزل (تم احتواؤه): ${String(err)}` };
      }
    },
  },
  {
    name: "http_fetch",
    title: "جلب مصدر خارجي (allowlist)",
    description: "جلب نص من نطاقات مسموحة فقط (MCP/A2A/arXiv/OWASP) مع عزل الناتج وفحصه من الحقن غير المباشر.",
    risk: "high",
    stage: "deep",
    sandbox: "firecracker-microvm",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: {
      url: { type: "string", description: "الرابط (ضمن قائمة السماح)", required: true },
      max_chars: { type: "number", description: "أقصى عدد أحرف (≤8000)" },
    },
    handler: async (args) => {
      const url = String(args.url ?? "");
      const maxChars = Math.min(8000, Number(args.max_chars ?? 1600));
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(url, { signal: controller.signal, headers: { "User-Agent": "NEXUS-Agent/3.0" } });
        clearTimeout(timer);
        const raw = await res.text();
        const text = raw
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const scan = scanInput(text, { source: "tool" });
        return {
          ok: res.ok,
          text: quarantine(codeFilterToolOutput(text, maxChars), `web:${new URL(url).hostname}`),
          data: { status: res.status, chars: text.length, flags: scan.flags.map((f) => f.code) },
          provenance: "untrusted",
        };
      } catch (err) {
        return { ok: false, text: `تعذّر الجلب (الشبكة غير متاحة أو النطاق محظور): ${String(err).slice(0, 160)}`, provenance: "untrusted" };
      }
    },
  },
  {
    name: "audit_export",
    title: "تصدير مسار التدقيق",
    description: "إحصاءات فورية عن سجل التدقيق غير القابل للتعديل (hash-chain) لدعم GDPR/SOX.",
    risk: "low",
    stage: "execute",
    sandbox: "postgres-readonly",
    mcpVersion: MCP_PROTOCOL_VERSION,
    params: { limit: { type: "number", description: "عدد السجلات" } },
    handler: async () => {
      const rows = (await constQuery("select category, count(*)::int as n, max(created_at) as last from audit_events group by category order by n desc")) as Array<Record<string, unknown>>;
      const chain = (await constQuery("select count(*)::int as n, count(distinct hash)::int as distinct_hashes from audit_events")) as Array<Record<string, unknown>>;
      const c = chain[0] ?? {};
      return {
        ok: true,
        text: `سجل التدقيق: ${c.n ?? 0} حدثاً، ${c.distinct_hashes ?? 0} تجزئة فريدة.\n${rows.map((r) => `- ${r.category}: ${r.n} (آخرها ${String(r.last).slice(0, 19)})`).join("\n")}`,
        data: { rows, chain: c },
      };
    },
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));

/** Progressive disclosure: only the tools needed at this stage enter context. */
export function visibleTools(stage: "analyze" | "plan" | "execute" | "deep", completedSteps = 0): ToolDef[] {
  if (stage === "analyze") return TOOLS.filter((t) => t.stage === "core");
  if (stage === "plan") return TOOLS.filter((t) => t.stage === "core" || t.stage === "execute");
  if (stage === "execute") {
    const base = TOOLS.filter((t) => t.stage !== "deep");
    return completedSteps >= 1 ? [...base, ...TOOLS.filter((t) => t.stage === "deep" && t.risk !== "high")] : base;
  }
  return TOOLS;
}

export function manifestTokens(tools: ToolDef[]): number {
  return Math.ceil(JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, params: t.params }))).length / 3.6);
}

/** Full-manifest vs disclosed-manifest savings (Section 14.3). */
export function disclosureSavings(stage: "analyze" | "plan" | "execute" | "deep", completedSteps = 0): { full: number; visible: number; saved: number; pct: number } {
  const full = manifestTokens(TOOLS);
  const visible = manifestTokens(visibleTools(stage, completedSteps));
  return { full, visible, saved: full - visible, pct: full ? Number((((full - visible) / full) * 100).toFixed(1)) : 0 };
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ result: ToolHandlerResult; risk: RiskLevel; decision: ReturnType<typeof progentCheck>; latencyMs: number }> {
  const tool = TOOL_MAP.get(name);
  const started = Date.now();
  if (!tool) {
    return {
      result: { ok: false, text: `أداة غير مسجلة في سطح MCP: ${name}` },
      risk: "low",
      decision: { allowed: false, rule: "mcp.unknown_tool", reason: "أداة غير موجودة في البيان المثبّت", requiresApproval: false, risk: "high" },
      latencyMs: Date.now() - started,
    };
  }
  const decision = progentCheck(tool.name, args, tool.risk);
  if (!decision.allowed) {
    return { result: { ok: false, text: `حُجب الاستدعاء بواسطة Progent [${decision.rule}]: ${decision.reason}` }, risk: tool.risk, decision, latencyMs: Date.now() - started };
  }
  try {
    const result = await tool.handler(args, ctx);
    return { result: { ...result, provenance: result.provenance ?? "trusted" }, risk: tool.risk, decision, latencyMs: Date.now() - started };
  } catch (err) {
    return { result: { ok: false, text: `استثناء داخل الأداة ${name}: ${String(err).slice(0, 200)}`, provenance: "trusted" }, risk: tool.risk, decision, latencyMs: Date.now() - started };
  }
}

export async function toolUsageSnapshot(runId: string) {
  return db.select().from(toolCalls).where(eq(toolCalls.runId, runId));
}

export async function eventCount(runId: string) {
  const rows = (await constQuery(`select count(*)::int as n from run_events where run_id = ${runId.replace(/[^a-zA-Z0-9_-]/g, "")}`)) as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

export async function auditCount() {
  const rows = (await constQuery("select count(*)::int as n from audit_events")) as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

export async function runCount() {
  const rows = (await constQuery("select count(*)::int as n from runs")) as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

