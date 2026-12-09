// SPDX-License-Identifier: Apache-2.0
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { agentApiKeys } from "@/db/schema";
import { bootstrap, getSettings, listKeys, syncEnvKeys } from "./config";
import { GROQ_URL, MODEL_CATALOG, costOf, envKeys, maskKey, specFor } from "./llm";
import { decryptSecret } from "./secrets";
import { recordAudit } from "./audit";

/**
 * Live connectivity diagnostics + real Groq API probe.
 * Nothing here is simulated: `testGroqKey` performs an actual HTTPS call to
 * https://api.groq.com/openai/v1/chat/completions and reports the real status,
 * latency, token usage, or the provider's error message verbatim.
 */

export interface GroqTestResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  model: string;
  keyLabel: string;
  content?: string;
  usage?: { prompt: number; completion: number; total: number };
  costUsd?: number;
  error?: string;
  code?: string;
  verdict: string;
}

function verdictFor(status: number, latencyMs: number, err?: string): string {
  if (status === 200) return `اتصال ناجح بـ Groq خلال ${latencyMs}ms — المفتاح والنموذج صالحان`;
  if (status === 401) return "المفتاح مرفوض (401 invalid_api_key) — تحقق من القيمة أو أنها مُبطلة";
  if (status === 403) return "ممنوع (403) — المفتاح لا يملك صلاحية هذا النموذج";
  if (status === 404) return "النموذج غير موجود (404 model_not_found) — راجع الأسماء في console.groq.com/docs/models";
  if (status === 422) return "معاملات غير صالحة (422) — غالباً max_completion_tokens أو temperature خارج النطاق";
  if (status === 429) return "تجاوز المعدل (429 rate_limit) — أضف مفتاحاً ثانياً إلى المجمع أو انتظر النافذة";
  if (status >= 500) return `خطأ من جانب Groq (${status}) — يُعاد المحاولة على النموذج الاحتياطي`;
  if (status === 0) return `تعذّر الوصول الشبكي: ${err ?? "لا استجابة"}`;
  return `حالة غير متوقعة (${status})`;
}

/** Real HTTPS call to Groq — used by the UI "اختبار الاتصال" button. */
export async function testGroqKey(input: { keyValue?: string; keyId?: string; model?: string; prompt?: string }): Promise<GroqTestResult> {
  await bootstrap();
  await syncEnvKeys();
  const settings = await getSettings();
  const model = (input.model ?? "").trim() || settings.fastModel || "openai/gpt-oss-20b";

  let keyValue = (input.keyValue ?? "").trim();
  let keyLabel = "مفتاح مُدخل يدوياً";
  if (!keyValue && input.keyId) {
    const rows = await db.select().from(agentApiKeys).where(sql`${agentApiKeys.id} = ${input.keyId}`).limit(1);
    if (rows[0]) {
      keyValue = decryptSecret(rows[0].keyValue);
      keyLabel = rows[0].label;
    }
  }
  if (!keyValue) {
    const pool = await listKeys();
    const first = pool.find((k) => k.enabled);
    if (first) {
      const rows = await db.select().from(agentApiKeys).where(sql`${agentApiKeys.id} = ${first.id}`).limit(1);
      keyValue = rows[0]?.keyValue ? decryptSecret(rows[0].keyValue) : "";
      keyLabel = first.label;
    }
  }

  const started = Date.now();
  if (!keyValue) {
    const result: GroqTestResult = {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      model,
      keyLabel: "—",
      error: "لا يوجد مفتاح: لا GROQ_API_KEY/GROQ_API_KEYS في البيئة ولا صفوف في agent_api_keys",
      code: "no_key",
      verdict: "ألصق مفتاحك (gsk_…) في حقل الاختبار أدناه، أو أضفه إلى .env ثم أعد تشغيل المعاينة",
    };
    await recordAudit({
      actor: "diagnostics",
      action: "groq_probe_no_key",
      category: "system",
      input: `model=${model}`,
      output: result.error,
      reasoning: "اختبار اتصال بدون أي مفتاح متاح",
      confidence: 1,
    });
    return result;
  }

  const spec = specFor(model);
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: "أنت مسبار اتصال. أجب بكلمة واحدة فقط." },
      { role: "user", content: (input.prompt ?? "").trim() || "قل: pong" },
    ],
    temperature: 0,
    max_completion_tokens: 16,
    top_p: 1,
    stream: false,
  };
  if (spec.supportsReasoningEffort) body.reasoning_effort = "low";

  let status = 0;
  let content = "";
  let usage: GroqTestResult["usage"];
  let errorText: string | undefined;
  let code: string | undefined;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    const res = await fetch(GROQ_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyValue}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    status = res.status;
    const text = await res.text();
    if (res.ok) {
      const data = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      content = data.choices?.[0]?.message?.content ?? "";
      usage = {
        prompt: data.usage?.prompt_tokens ?? 0,
        completion: data.usage?.completion_tokens ?? 0,
        total: data.usage?.total_tokens ?? 0,
      };
    } else {
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string; code?: string; type?: string } };
        errorText = parsed.error?.message ?? text.slice(0, 300);
        code = parsed.error?.code ?? parsed.error?.type;
      } catch {
        errorText = text.slice(0, 300);
      }
    }
  } catch (err) {
    status = 0;
    errorText = String(err instanceof Error ? err.message : err).slice(0, 300);
    code = "network_error";
  }

  const latencyMs = Date.now() - started;
  const result: GroqTestResult = {
    ok: status === 200,
    status,
    latencyMs,
    model,
    keyLabel,
    content: content || undefined,
    usage,
    costUsd: usage ? costOf(model, usage.prompt, usage.completion) : undefined,
    error: errorText,
    code,
    verdict: verdictFor(status, latencyMs, errorText),
  };

  await recordAudit({
    actor: "diagnostics",
    action: result.ok ? "groq_probe_ok" : "groq_probe_failed",
    category: "system",
    input: `key=${maskKey(keyValue)} model=${model}`,
    output: `status=${status} latency=${latencyMs}ms${result.ok ? ` tokens=${usage?.total ?? 0}` : ` error=${(errorText ?? "").slice(0, 180)}`}`,
    reasoning: result.verdict,
    confidence: result.ok ? 1 : 0.2,
  });

  return result;
}

export interface Diagnostics {
  generatedAt: string;
  env: {
    groqApiKey: boolean;
    groqApiKeys: boolean;
    numbered: string[];
    detected: Array<{ label: string; masked: string }>;
  };
  database: {
    total: number;
    enabled: number;
    closed: number;
    open: number;
    halfOpen: number;
    entries: Array<Record<string, unknown>>;
  };
  network: { reachable: boolean; status: number; latencyMs: number; detail: string };
  settings: Record<string, unknown>;
  catalog: Array<{ id: string; label: string; context: number; speed: string }>;
  mode: "live" | "simulation";
  liveProbe?: GroqTestResult;
  verdict: string;
  nextSteps: string[];
}

export async function diagnose(opts: { live?: boolean; model?: string } = {}): Promise<Diagnostics> {
  await bootstrap();
  await syncEnvKeys();
  const settings = await getSettings();
  const keys = await listKeys();
  const envDetected = envKeys().map((k) => ({ label: k.label, masked: maskKey(k.keyValue) }));

  // Network probe: an unauthenticated call must answer (401) — that proves egress works.
  const started = Date.now();
  let status = 0;
  let detail = "";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const res = await fetch(GROQ_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "qwen/qwen3.8-27b", messages: [{ role: "user", content: "ping" }], max_completion_tokens: 1 }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    status = res.status;
    detail = (await res.text()).slice(0, 220);
  } catch (err) {
    detail = String(err instanceof Error ? err.message : err).slice(0, 220);
  }
  const network = { reachable: [200, 401, 429].includes(status), status, latencyMs: Date.now() - started, detail };

  const rows = await db.select().from(agentApiKeys);
  const database = {
    total: rows.length,
    enabled: rows.filter((r) => r.enabled).length,
    closed: rows.filter((r) => r.breakerState === "CLOSED").length,
    open: rows.filter((r) => r.breakerState === "OPEN").length,
    halfOpen: rows.filter((r) => r.breakerState === "HALF_OPEN").length,
    entries: rows.map((r) => ({
      id: r.id,
      label: r.label,
      provider: r.provider,
      masked: maskKey(decryptSecret(r.keyValue)),
      source: r.source,
      priority: r.priority,
      breakerState: r.breakerState,
      failures: r.failures,
      successes: r.successes,
      enabled: r.enabled,
      lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
    })),
  };

  const enabledGroqKeys = keys.filter((key) => key.enabled && key.provider === "groq");
  const mode: "live" | "simulation" = settings.simulation || enabledGroqKeys.length === 0 ? "simulation" : "live";
  const liveProbe = opts.live ? await testGroqKey({ model: opts.model }) : undefined;

  const nextSteps: string[] = [];
  if (!network.reachable) nextSteps.push(`الشبكة لا تصل إلى api.groq.com (${network.status || "no response"}) — تحقق من الخروج إلى الإنترنت/البروكسي`);
  if (keys.length === 0) nextSteps.push("لا مفاتيح مسجّلة: ألصق مفتاح Groq في «اختبار الاتصال» بالإعدادات ثم احفظه في المجمع");
  if (keys.length > 0 && database.open === keys.length) nextSteps.push("كل المفاتيح في حالة OPEN — أصلح السبب ثم صفّر مفتاح الدائرة");
  if (settings.simulation) nextSteps.push("وضع المحاكاة مفعّل يدوياً — أطفئه لاستخدام النماذج الحية");
  if (liveProbe && !liveProbe.ok) nextSteps.push(liveProbe.verdict);
  if (!nextSteps.length) nextSteps.push("كل شيء جاهز: أي مهمة جديدة ستُنفَّذ عبر نماذج Groq الحية");

  const verdict =
    !network.reachable
      ? "لا يمكن الوصول إلى Groq من بيئة التشغيل"
      : mode === "live"
        ? `متصل بـ Groq — ${keys.length} مفتاح (${database.closed} بحالة CLOSED) والنماذج: ${settings.primaryModel} / احتياطي ${settings.fallbackModel}`
        : `غير متصل: ${keys.length === 0 ? "لا يوجد مفتاح API" : "المفاتيح غير صالحة أو مقفلة"} — الوكيل يعمل بمحرك المحاكاة الحتمي`;

  return {
    generatedAt: new Date().toISOString(),
    env: {
      groqApiKey: Boolean(process.env.GROQ_API_KEY),
      groqApiKeys: Boolean(process.env.GROQ_API_KEYS),
      numbered: [1, 2, 3, 4, 5, 6].filter((i) => Boolean(process.env[`GROQ_API_KEY_${i}`])).map((i) => `GROQ_API_KEY_${i}`),
      detected: envDetected,
    },
    database,
    network,
    settings: {
      primaryModel: settings.primaryModel,
      fallbackModel: settings.fallbackModel,
      fastModel: settings.fastModel,
      reasoningModel: settings.reasoningModel,
      simulation: settings.simulation,
      contextBudget: settings.contextBudget,
      maxTokens: settings.maxTokens,
      temperature: settings.temperature,
    },
    catalog: MODEL_CATALOG.map((m) => ({ id: m.id, label: m.label, context: m.context, speed: m.speed })),
    mode,
    liveProbe,
    verdict,
    nextSteps,
  };
}
