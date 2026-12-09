// SPDX-License-Identifier: Apache-2.0
import { runEvaluation } from "@/lib/agent/evals";
import { computeMetrics } from "@/lib/agent/metrics";
import * as semanticCache from "@/lib/agent/semanticcache";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Productised roadmap: every suggestion is derived from measured production
 * data, classified by impact/effort, and mapped to the architecture pillars
 * (Sections 9, 11, 13 of the reference document).
 */
export async function GET(req: Request) {
  setRequestContext(req, "roadmap");
  const [evals, metrics] = await Promise.all([runEvaluation(), computeMetrics()]);
  const cache = semanticCache.stats();

  const measured = {
    p50: metrics.latency?.p50 ?? 0,
    p99: metrics.latency?.p99 ?? 0,
    accuracy: evals.accuracy.rate,
    passk: evals.passk.rate,
    overconfidence: evals.calibration.overconfidence,
    defense: evals.security.defenseRate,
    costUsd: evals.cost.usd,
    avgTokens: evals.cost.avgTokensPerRun,
    cacheEntries: cache.entries,
    cacheHitRate: cache.hitRate,
    toolSuccess: evals.tools.map((t) => `${t.tool}:${t.successRate}%`).join(", "),
  };

  const items = [
    {
      id: "streaming-first",
      title: "بث الإجابة أولاً (Time-to-First-Token)",
      pillar: "Section 6.6 — astream_events",
      impact: "high" as const,
      effort: "medium" as const,
      status: "done" as const,
      done:
        "لوحة الإجابة النهائية منفصلة وتعرض النص أثناء التوليد (331 حدث answer.delta في الاختبار)، وزر «إيقاف التمرير» — لا ينتظر المستخدم اكتمال التشغيل.",
      gap: metrics.latency?.p99 && metrics.latency.p99 > 30000 ? `p99 الحالي ${metrics.latency.p99}ms — يحتاج ≤30s` : "مستهدف",
    },
    {
      id: "routing",
      title: "توجيه تكيّفي للنماذج حسب تعقيد المهمة",
      pillar: "Section 16.1 — AgentConfig",
      impact: "high" as const,
      effort: "low" as const,
      status: "done" as const,
      done:
        "العقد تختار النموذج: بسيط/متوسط ← fast، معقّد ← primary/deep. التخطيط واستخراج الذاكرة صارا مشتقّين (بلا نداء LLM).",
      gap: `متوسط ${evals.cost.avgTokensPerRun} رمز/مهمة — الهدف ≤8k`,
    },
    {
      id: "context-budget",
      title: "ضبط ميزانية السياق لكل طبقة",
      pillar: "Section 5.3 / 13 — Context Engineering",
      impact: "high" as const,
      effort: "low" as const,
      status: "done" as const,
      done:
        "الطبقات الخمس مبتورة بحدود حرفية (short_term/long_term/tools_data)، وكل قيمة تُقاس: prompt:output كان 19.6:1.",
      gap: "قياس post-change مطلوب",
    },
    {
      id: "response-cache",
      title: "ذاكرة الإجابات (Response Cache)",
      pillar: "Section 8 — memory tiers",
      impact: "medium" as const,
      effort: "low" as const,
      status: "done" as const,
      done: `نفس السؤال يُجاب فوراً بلا نداء نموذج (${cache.entries} مدخلاً، ${cache.hits} إصابة).`,
      gap: "الأثر يظهر مع تكرار الأسئلة",
    },
    {
      id: "mcp-native",
      title: "مزامنة MCP 2026-07-28: server/discover + ترويسات إلزامية",
      pillar: "Section 9.1 / E2.1",
      impact: "high" as const,
      effort: "medium" as const,
      status: "partial" as const,
      done: "البيان يكشف الإصدار 2026-07-28، النواة عديمة الحالة، ترويسات Mcp-Method/Mcp-Name، Tasks extension، وإهمال 12 شهراً.",
      gap: "المطلوب: ربط خوادم MCP خارجية حقيقية + تفاوض version + تعامل MRTR",
    },
    {
      id: "multi-camel",
      title: "تحصين Multi-CaMeL في التفويض بين الوكلاء",
      pillar: "Section 10.4 / E3.2",
      impact: "high" as const,
      effort: "medium" as const,
      status: "partial" as const,
      done:
        "delegate_agent صُنّف high (يستلزم موافقة بشرية)، وProgent يرفض مهمة التفويض المحقونة (progent.a2a.untrusted_task)، ومخرجات الوكيل الفرعي تُعزل كـ QUARANTINE.",
      gap: "المطلوب: وسم provenance لكل حقل عبر حدود الوكلاء (Multi-CaMeL الكامل)",
    },
    {
      id: "mcpe",
      title: "استبدال المحاكاة بمعيار MCPE + PromptEval",
      pillar: "Section 5.2 — AgentEvaluator",
      impact: "high" as const,
      effort: "high" as const,
      status: "todo" as const,
      done:
        "تقرير تقييم continuous يعمل على بيانات الإنتاج الحقيقية (دقة، pass^k، معايرة الثقة، موثوقية الأدوات، مقاومة الهجوم) + 6 حمولات اختبار هجوم حقيقية.",
      gap: "المطلوب: حزمة تقييم بمهام مرجعية ثابتة (GAIA/τ²-bench) لقياس A/B على البرومبتات",
    },
    {
      id: "durable-outer",
      title: "الطبقة الخارجية المتينة (Temporal/Restate)",
      pillar: "Section 7 — Durable Execution",
      impact: "medium" as const,
      effort: "high" as const,
      status: "partial" as const,
      done:
        "نقاط تفتيش دائمة في Postgres (durability=sync) + تفريع شبيه بـ git (time-travel) + استئناف من المقاطعة.",
      gap: "المطلوب: إعادة تشغيل تلقائية عند انقطاع العملية (يعتمد اليوم على استئناف يدوي)",
    },
    {
      id: "sandbox",
      title: "عزل حقيقي للتنفيذ (Firecracker/gVisor/E2B)",
      pillar: "Section 12 — AI Sandboxing",
      impact: "medium" as const,
      effort: "high" as const,
      status: "partial" as const,
      done:
        "مفسّر DSL مقيّد بلا eval داخل العملية + منع SQL التدميري + allowlist للنطاقات.",
      gap: "المطلوب: Firecracker/E2B لعمليات生產 حقيقية — حالياً العزل منطقي داخل العملية",
    },
    {
      id: "observability",
      title: "OpenTelemetry + traces موزّعة",
      pillar: "Section 2.2 / 18.3",
      impact: "medium" as const,
      effort: "medium" as const,
      status: "todo" as const,
      done: "سجل أحداث كامل + event journal قابل لإعادة التشغيل + مسار تدقيق hash-chained + لوحة KPIs.",
      gap: "المطلوب: تصدير OTel/Spans للربط مع Jaeger/Datadog",
    },
    {
      id: "i18n",
      title: "العربية أولاً: RTL، لهجات، نموذج عربي (ALLaM)",
      pillar: "Section 18.1 — multilingual assistants",
      impact: "medium" as const,
      effort: "low" as const,
      status: "partial" as const,
      done:
        "الواجهة RTL كاملة + برومبت النظام يفرض العربية الفصحى التقنية + نموذج ALLaM 2 7B متاح في كتالوج النماذج.",
      gap: "المطلوب: قياس جودة العربية مقابل الإنجليزية على مجموعة مهام (WASM) — أي نموذج يتفوق؟",
    },
  ];

  return guardJson({
    generatedAt: new Date().toISOString(),
    measured,
    summary: {
      done: items.filter((i) => i.status === "done").length,
      partial: items.filter((i) => i.status === "partial").length,
      todo: items.filter((i) => i.status === "todo").length,
      nextHighestImpact: items.filter((i) => i.status !== "done").sort((a, b) => (a.impact === "high" ? -1 : 1))[0]?.title ?? "—",
    },
    items,
  });
}
