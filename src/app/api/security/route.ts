// SPDX-License-Identifier: Apache-2.0
import { bootstrap } from "@/lib/agent/config";
import { progentCheck, quarantine, ruleOfTwo, scanInput, canFlow, labelFor, descriptionDrift } from "@/lib/agent/security";
import { TOOL_MAP, TOOLS } from "@/lib/agent/tools";
import { recordAudit } from "@/lib/agent/audit";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Layer 5 laboratory: scan arbitrary text / tool calls on demand. */
export async function POST(req: Request) {
  setRequestContext(req, "security");
  await bootstrap();
  const body = (await req.json()) as { text?: string; source?: "user" | "tool" | "document"; tool?: string; args?: Record<string, unknown> };
  const text = body.text ?? "";
  const scan = scanInput(text, { source: body.source ?? "user" });
  const two = ruleOfTwo({
    processesUntrusted: scan.provenance !== "trusted",
    accessesSensitive: Boolean(body.tool && TOOL_MAP.get(body.tool)?.risk !== "low"),
    changesExternalState: ["http_fetch", "artifact_write", "sandbox_exec", "memory_write"].includes(body.tool ?? ""),
  });
  const progent = body.tool ? progentCheck(body.tool, body.args ?? {}, TOOL_MAP.get(body.tool)?.risk ?? "low") : null;
  const flow = {
    from: labelFor(scan.provenance, "internal"),
    to: labelFor("trusted", "internal"),
    allowed: canFlow(labelFor(scan.provenance, "internal"), labelFor("trusted", "internal")),
  };

  await recordAudit({
    actor: "prompt-security-guard",
    action: "manual_scan",
    category: "security",
    input: text.slice(0, 800),
    output: `risk=${scan.risk} flags=${scan.flags.map((f) => f.code).join(",") || "none"}`,
    reasoning: "فحص يدوي في مختبر الأمان (Layer 5)",
    confidence: Number((1 - scan.score).toFixed(2)),
    tools: body.tool ? [body.tool] : [],
  });

  return guardJson({
    scan,
    quarantinePreview: quarantine(scan.sanitized).slice(0, 900),
    ruleOfTwo: two,
    progent,
    flow,
    drift: descriptionDrift(TOOLS[0]?.description, TOOLS[0]?.description ?? ""),
    catalog: TOOLS.map((t) => ({ name: t.name, risk: t.risk, sandbox: t.sandbox, stage: t.stage })),
    owasp: [
      "LLM01 Prompt Injection — حارس الإرشادات + CaMeL + Progent + كاشف النموذج",
      "LLM02 Sensitive Information Disclosure — وسوم السرية FIDES + تنكير GDPR",
      "LLM06 Excessive Agency — مصفوفة المخاطر + موافقة بشرية + Rule of Two",
      "LLM08 Vector & Embedding Weaknesses — عزل المحتوى المؤرشف وتصفية bi-temporal",
      "LLM10 Model Theft / key abuse — مجمع مفاتيح بمفتاح دائرة ومعدل رموز",
    ],
  });
}
