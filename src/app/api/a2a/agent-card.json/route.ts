// SPDX-License-Identifier: Apache-2.0
import { A2A_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION, TOOLS } from "@/lib/agent/tools";
import { bootstrap, getSettings, listKeys } from "@/lib/agent/config";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A2A-inspired discovery card; full A2A task lifecycle and signed cards are not implemented. */
export async function GET(req: Request) {
  setRequestContext(req, "a2a");
  await bootstrap();
  const settings = await getSettings();
  const keys = await listKeys();
  const origin = new URL(req.url).origin;

  return guardJson({
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: "NEXUS Enterprise AI Agent",
    description: "وكيل تجريبي أحادي المشغّل: تنسيق مهام مخصص، بوابة Groq، أدوات داخلية، ذاكرة PostgreSQL، نقاط حفظ تطبيقية، ومراجعة موافقة.",
    version: "0.1.1",
    url: `${origin}/api/agent/runs`,
    preferredTransport: "JSON",
    additionalInterfaces: [
      { url: `${origin}/api/agent/runs`, transport: "JSON" },
      { url: `${origin}/api/agent/runs/{id}/stream`, transport: "SSE" },
    ],
    provider: { organization: "NEXUS Platform", url: origin },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    securitySchemes: { httpBasic: { type: "http", scheme: "basic", description: "Single-operator gateway configured by APP_AUTH_USER and APP_AUTH_PASSWORD" } },
    supportsAuthenticatedExtendedCard: false,
    implementationStatus: {
      status: "discovery-preview",
      fullA2ATaskLifecycle: false,
      signedAgentCard: false,
      note: "The card advertises application endpoints for discovery; A2A task JSON-RPC bindings, signed cards, and interoperable task lifecycle are not implemented.",
    },
    iconUrl: null,
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "text/markdown", "application/json"],
    skills: [
      { id: "enterprise-reasoning", name: "استدلال مؤسسي", description: "تحليل، تخطيط، تنفيذ، تحقق، تصحيح ذاتي مع درجات ثقة", tags: ["react", "tot", "reflexion"], examples: ["حلل مخاطر تبني MCP 2026-07-28 في منصتنا"] },
      { id: "knowledge-rag", name: "استرجاع معرفي هجين", description: "RAG فوق مخزن المستندات مع دمج متجهات/BM25/كيانات", tags: ["rag", "memory"], examples: ["ما دفاعات CaMeL وFIDES وProgent؟"] },
      { id: "governance-audit", name: "حوكمة وتدقيق", description: "مسار تدقيق بسلسلة تجزئة، تصدير CSV، ودعم GDPR/SOX", tags: ["audit", "gdpr", "sox"], examples: ["صدّر سجل التدقيق لآخر تشغيل"] },
      { id: "safe-compute", name: "حوسبة معزولة", description: "مفسّر حسابي آمن وتنفيذ DSL داخل عزل بلا eval", tags: ["sandbox", "wasm"], examples: ["احسب (128000*0.35)/2"] },
    ],
    toolCount: TOOLS.length,
    toolManifest: { plannedMcpProtocolVersion: MCP_PROTOCOL_VERSION, endpoint: `${origin}/api/tools`, compatibility: "internal-manifest-only" },
    models: { primary: settings.primaryModel, fallback: settings.fallbackModel, fast: settings.fastModel, reasoning: settings.reasoningModel },
    signature: {
      algorithm: "JWS (RFC 7515) + JCS (RFC 8785)",
      status: keys.length ? "unsigned-dev-card" : "unsigned-simulation-card",
      note: "بطاقات الإنتاج تُوقّع بمفتاح JWS من مزود الهوية؛ هذه البطاقة للتطوير.",
    },
  });
}
