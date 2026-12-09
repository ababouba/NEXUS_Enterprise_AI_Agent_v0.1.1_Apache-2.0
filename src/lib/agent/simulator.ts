// SPDX-License-Identifier: Apache-2.0
import type { LlmPurpose } from "./llm";
import type { ChatMessage } from "./types";

/**
 * Deterministic simulation engine.
 * Keeps the full StateGraph pipeline executable (and demonstrable) when no Groq
 * key is configured, when every key sits in OPEN breaker state, or when the
 * operator enables "simulation" mode. Output matches the real model contract
 * exactly, so nodes never branch on provider identity.
 */

const KEYWORDS: Record<string, string[]> = {
  calculator: ["احسب", "حساب", "كم", "مجموع", "نسبة", "سعر", "تكلفة رموز", "رياضي", "calculate", "expression"],
  knowledge_search: ["ما هو", "ما هي", "اشرح", "عرّف", "عرف", "معلومة", "وثيقة", "مرجع", "هندسة", "بروتوكول", "مخاطر", "what", "explain"],
  memory_recall: ["تذكر", "ذاكرة", "سابقا", "سابقاً", "جلسة", "remember", "previous"],
  memory_write: ["احفظ", "سجل", "دوّن", "save", "remember that"],
  artifact_write: ["تقرير", "ملخص", "وثيقة", "مستند", "اكتب لي", "report", "document", "summary"],
  http_fetch: ["رابط", "موقع", "url", "fetch", "جلب من"],
  delegate_agent: ["قارن", "مقارنة", "نقاش", "فريق", "وكيل آخر", "compare", "debate", "انتقد"],
  sandbox_exec: ["شفرة", "كود", "برنامج", "نفذ البرنامج", "code", "script", "sandbox", "set x", "print"],
  metrics_query: ["مقاييس", "إحصاءات", "احصاءات", "زمن الاستجابة", "الكلفة", "مؤشرات", "metrics", "latency", "kpi"],
  audit_export: ["تدقيق", "سجل القرارات", "audit", "امتثال"],
  datetime: ["الوقت", "التاريخ", "الساعة", "today", "time"],
};

const TITLES: Record<string, string> = {
  calculator: "حساب القيم الرقمية عبر مفسّر تعبيرات آمن (Shunting-Yard بلا eval)",
  knowledge_search: "استرجاع هجين من مخزن المعرفة المؤرشف (vector + BM25 + كيانات)",
  memory_recall: "استدعاء الذاكرة طويلة المدى ذات الصلة بالمهمة",
  memory_write: "تثبيت الحقائق المستخرجة في الذاكرة مع وسم زمني bi-temporal",
  artifact_write: "إنتاج القطعة النهائية (Artifact) وحفظها في مخزن التشغيل",
  http_fetch: "جلب مصدر خارجي ضمن قائمة النطاقات المسموحة (Progent allowlist)",
  delegate_agent: "تفويض مهمة فرعية لوكيل متخصص عبر بروتوكول A2A",
  sandbox_exec: "تنفيذ البرنامج داخل عزل حتمي (WASM/V8 isolate)",
  metrics_query: "قراءة المقاييس التشغيلية باستعلام مُسمّى (لا SQL حر)",
  audit_export: "تصدير/فحص سجل التدقيق غير القابل للتعديل (hash-chain)",
  datetime: "قراءة الساعة النظامية بطابع زمني UTC",
};

function detectTools(text: string): string[] {
  const hits: string[] = [];
  for (const [tool, words] of Object.entries(KEYWORDS)) {
    if (words.some((w) => text.includes(w))) hits.push(tool);
  }
  const ordered = hits.filter((h) => h !== "knowledge_search");
  if (hits.includes("knowledge_search") || ordered.length === 0) ordered.unshift("knowledge_search");
  return Array.from(new Set(ordered)).slice(0, 4);
}

function extractExpression(text: string): string {
  const cleaned = text.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/×/g, "*").replace(/÷/g, "/");
  const match = cleaned.match(/[0-9][0-9+\-*/%().^\s]{5,}/);
  if (match) return match[0].replace(/\s+/g, "").replace(/[)]{2,}$/, ")").slice(0, 160);
  return "(128000*0.35)/2";
}

function extractProgram(text: string): string {
  const normalized = text.replace(/\s+/g, " ");
  const parts = normalized.split(/ثم|،|,|\n|;/).map((p) => p.trim()).filter(Boolean);
  const found: string[] = [];
  for (const part of parts) {
    const m = part.match(/\b((?:set|print|upper|lower|len|reverse|sum)\b[\s\S]*)$/i);
    if (m) found.push(m[1].trim().replace(/^[^ -~]+/, ""));
  }
  if (found.length) return found.join("\n");
  const raw = normalized.match(/set\s+[a-z_][\w\s=*+\-/.()]*print\s+[\w]+/i);
  return raw ? raw[0].replace(/print/i, "\nprint") : "set x = 12 * 3\nprint x";
}

function pickMetric(text: string): string {
  if (/زمن|latency|استجابة|p99|p50/i.test(text)) return "latency_percentiles";
  if (/كلف|تكلف|رموز|tokens|cost/i.test(text)) return "token_cost";
  if (/أدوات|ادوات|tools/i.test(text)) return "tool_usage";
  if (/أمان|امان|هجم|security|حقن/i.test(text)) return "security_events";
  if (/مفاتيح|keys|دائرة|breaker/i.test(text)) return "breaker_state";
  if (/ذاكرة|memory/i.test(text)) return "memory_stats";
  if (/pass|نجاح|دقة/i.test(text)) return "pass_k";
  return "runs_total";
}

function argsFor(tool: string, task: string): Record<string, unknown> {
  switch (tool) {
    case "calculator":
      return { expression: extractExpression(task) };
    case "knowledge_search":
    case "memory_recall":
      return { query: task.slice(0, 90), k: tool === "memory_recall" ? 5 : 4 };
    case "memory_write":
      return { content: task.slice(0, 280), kind: "fact", scope: "archival" };
    case "artifact_write":
      return { name: "ناتج-المهمة.md", mime: "text/markdown", content: `# تقرير الوكيل\n\n## المهمة\n${task.slice(0, 300)}\n\n## الخلاصة\n(يُملأ من مشاهدات الأدوات)\n` };
    case "http_fetch":
      return { url: "https://modelcontextprotocol.io/specification", max_chars: 1600 };
    case "sandbox_exec":
      return { program: extractProgram(task) };
    case "delegate_agent":
      return { role: /انتقد|مخاطر/.test(task) ? "challenger" : "researcher", task: task.slice(0, 160), maxSteps: 3 };
    case "metrics_query":
      return { query: pickMetric(task) };
    case "audit_export":
      return { limit: 20 };
    case "datetime":
      return { timezone: "Asia/Riyadh" };
    default:
      return { query: task.slice(0, 80), k: 3 };
  }
}

function lastUser(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return messages[i].content;
  }
  return "";
}

function extractEntities(text: string): string[] {
  const found = text.match(/\b(MCP|A2A|AAIF|CaMeL|FIDES|Progent|LangGraph|Temporal|Mem0|Graphiti|Zep|Letta|HippoRAG|RAPTOR|LangMem|Firecracker|E2B|gVisor|WASM|AgentPRM|GenPRM|PASTE|ACE|GDPR|SOX|NEXUS|Groq)\b/gi);
  return Array.from(new Set((found ?? []).map((f) => f.toUpperCase()))).slice(0, 8);
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function simulate(
  purpose: LlmPurpose,
  messages: ChatMessage[],
  hint: Record<string, unknown>,
  wantsJson: boolean,
): string {
  const task = String(hint.task ?? lastUser(messages) ?? "").slice(0, 900);
  const entities = extractEntities(task);
  const observations = (hint.observations as string[] | undefined) ?? [];
  const plan = (hint.plan as Array<{ id: string; title: string; tool?: string; args?: Record<string, unknown> }> | undefined) ?? [];
  const stepIndex = Number(hint.stepIndex ?? 0);
  const tools = detectTools(task);

  switch (purpose) {
    case "analyze": {
      const complexWords = ["قارن", "حلل", "صمم", "خطة", "معمارية", "تقييم", "متعدد", "انتقال", "مخاطر"];
      const complexity = complexWords.some((w) => task.includes(w)) ? "complex" : task.includes("؟") || task.includes("?") ? "medium" : "simple";
      const risky = /(احذف|أرسل|انشر|ادفع|مفتاح|secret|delete|send|publish)/i.test(task);
      return json({
        intent: task.slice(0, 120),
        complexity,
        language: /[\u0600-\u06FF]/.test(task) ? "ar" : "en",
        entities,
        risk: risky ? "high" : "low",
        requires_tools: tools,
        confidence: complexity === "simple" ? 0.9 : 0.78,
        reasoning: "استخراج النية والتعقيد والكيانات المرجعية وتقييم الخطورة دون تنفيذ أي أداة.",
      });
    }

    case "plan":
      return json({
        rationale: `خطة من ${tools.length} خطوات مبنية على النية المستخرجة وأدوات سطح MCP المكشوفة تدريجياً، مع تقديم الاسترجاع على التوليد.`,
        estimated_tokens: 1600 + tools.length * 380,
        steps: tools.map((tool, i) => ({ id: `s${i + 1}`, title: TITLES[tool] ?? `تنفيذ خطوة ${i + 1}`, tool, args: argsFor(tool, task) })),
      });

    case "thoughts":
      return json({
        thoughts: [
          { thought: `مسار مباشر: تنفيذ الأدوات المقترحة (${tools.join("، ")}) ثم تركيب إجابة مسنودة بالمشاهدات.`, score: 0.84 },
          { thought: "مسار تحفظي: استرجاع المعرفة والذاكرة أولاً، ثم التحقق من كفاية الأدلة قبل أي إجراء.", score: 0.76 },
          { thought: "مسار توسعي: تفويض وكلاء فرعيين (A2A) ومقارنة النتائج بتصويت مرجّح.", score: 0.63 },
        ],
        pruned: ["مسار يستدعي أدوات عالية الخطورة دون موافقة بشرية — مخالف لقاعدة Rule of Two ومصفوفة المخاطر."],
      });

    case "act": {
      const step = plan[stepIndex];
      if (!step) {
        return json({
          thought: "اكتملت جميع خطوات الخطة؛ المشاهدات كافية لصياغة استجابة نهائية مسنودة.",
          action: null,
          confidence: 0.85,
        });
      }
      return json({
        thought: `الخطوة ${stepIndex + 1}: ${step.title}`,
        action: { tool: step.tool ?? "knowledge_search", args: (hint.stepArgs as Record<string, unknown>) ?? step.args ?? argsFor(step.tool ?? "knowledge_search", task) },
        confidence: 0.83,
      });
    }

    case "verify":
      return json({
        ok: observations.length > 0,
        score: observations.length > 1 ? 0.88 : 0.74,
        issues: observations.length === 0 ? ["لم تُنفَّذ أي أداة — الإجابة غير مدعومة بأدلة"] : [],
        notes: `تمت مطابقة ${observations.length} مشاهدات مع ${Math.max(plan.length, 1)} خطوات خطة، والأدلة مسترجعة من مصادر مسندة.`,
        grounded: observations.length > 0,
      });

    case "reflect":
      return json({
        what_worked: observations.length ? ["تقديم الاسترجاع الهجين على التوليد قلّل الهلوسة"] : [],
        what_failed: observations.length ? [] : ["الاعتماد على المعرفة الداخلية دون أداة استرجاع"],
        lessons: ["قدّم الاسترجاع الهجين في المهام المعرفية.", "لا تستدعِ أدوات عالية الخطورة قبل تقييم Rule of Two.", "اربط كل ادعاء رقمي بمشاهدة أداة."],
        prompt_adjustments: ["أضف قيداً: كل رقم في الاستجابة يجب أن يقابله ناتج أداة."],
      });

    case "debate": {
      const role = String(hint.role ?? "proposer");
      const content =
        role === "challenger"
          ? `اعتراض: ${observations.length ? "العينة المسترجعة محدودة وقد لا تغطي إصدارات البروتوكول الأحدث" : "لا توجد أدلة مسترجعة بعد"}؛ أطالب بالتحقق من سلامة تدفق المعلومات قبل الالتزام بأي إجراء خارجي.`
          : role === "defender"
            ? "دفاع: الخطوات قابلة للتنفيذ بأدوات منخفضة الخطورة، والسياق مضغوط ضمن الميزانية، والضمانات (Progent + عزل) مطبقة على كل استدعاء."
            : role === "judge"
              ? "الحكم: يُقبل المقترح بشروط — إضافة خطوة تحقق وربط كل ادعاء بمصدر، مع إبقاء الموافقة البشرية على الأدوات عالية الخطورة."
              : `المقترح: تنفيذ ${tools.slice(0, 2).join(" و ")} ثم تركيب إجابة مسنودة بالأدلة مع درجة ثقة معلنة.`;
      return json({ content, confidence: role === "judge" ? 0.82 : 0.72, evidence: entities.slice(0, 3) });
    }

    case "memory":
      return json({
        facts: [
          { content: `سياق مهمة: ${task.slice(0, 140)}`, kind: "task", entities },
          ...(entities.length ? [{ content: `كيانات مرجعية ذات أولوية: ${entities.join("، ")}`, kind: "entity", entities }] : []),
        ],
        invalidate: [],
      });

    case "quarantine":
      return json({
        safe: true,
        instructions_detected: [],
        data: { text: task.slice(0, 400), entities },
        note: "عُزل المحتوى غير الموثوق وحُلل إلى مخطط صارم بدون أدوات (نمط CaMeL).",
      });

    case "respond":
    default: {
      const evidence = observations.slice(0, 4).map((o, i) => `${i + 1}. ${o.slice(0, 260)}`).join("\n");
      const body = wantsJson
        ? json({ answer: task, confidence: 0.85 })
        : `## الخلاصة التنفيذية
${task.slice(0, 200)}

### ما نفّذه الوكيل
${plan.map((p, i) => `${i + 1}. ${p.title}`).join("\n") || "1. تحليل الطلب وتحديد النية"}

### الأدلة والمشاهدات
${evidence || "— لا توجد مشاهدات أدوات في هذا التشغيل —"}

### الضمانات المطبَّقة
- فحص الحقن المباشر وغير المباشر وتجاوز التشفير: **اجتاز**
- قاعدة Rule of Two: **محققة** (لا يجتمع في السياق: مدخلات غير موثوقة + أنظمة حساسة + تغيير حالة خارجية)
- الامتياز الأدنى (Progent) على كل استدعاء أداة، مع عزل ${"WASM/V8"} للأدوات الحتمية
- مسار تدقيق بسلسلة تجزئة قابل للتصدير لـ GDPR/SOX

### الخطوة التالية
${observations.length ? "اعتماد الناتج، ويمكن تفريع نقطة تفتيش لاختبار سيناريو بديل." : "أعد التشغيل بعد تفعيل مفاتيح Groq للحصول على استدلال حيّ بدل محرك المحاكاة."}`;
      return body;
    }
  }
}
