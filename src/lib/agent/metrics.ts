// SPDX-License-Identifier: Apache-2.0
import { constQuery } from "./sql";
import { bootstrap, getSettings, listKeys, stats } from "./config";
import { verifyChain } from "./audit";
import { activeRuns } from "./bus";
import { A2A_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION, TOOLS, disclosureSavings, manifestTokens, visibleTools } from "./tools";
import { cached } from "./cache";

const q = async (text: string) => (await constQuery(text)) as Array<Record<string, unknown>>;
const num = (v: unknown) => Number(v ?? 0);

export interface MetricsPayload {
  generatedAt: string;
  live: { activeRuns: string[]; mode: string };
  totals: Record<string, number>;
  latency: Record<string, number>;
  cost: Record<string, number | string>;
  passk: Record<string, number | string>;
  security: { defenseRate: number; scans: number; flags: number; blocked: number; approvals: number };
  speculation: { hits: number; misses: number; matchRate: number; tokensSaved: number };
  contextSavings: { disclosureSaved: number; disclosurePct: number; budget: number };
  tools: Array<Record<string, string | number>>;
  nodes: Array<Record<string, string | number>>;
  audits: Array<{ category: string; n: number }>;
  memory: Array<{ scope: string; active: number; invalidated: number; hits: number }>;
  chain: { ok: boolean; checked: number; brokenAt?: number };
  store: { documents: number; memories: number; keys: number; coreBlocks: number };
  keys: { total: number; available: number; open: number };
  targets: Array<{ kpi: string; target: string; actual: string; ok: boolean }>;
}

/** AgentEvaluator (Layer 2) — operational KPI snapshot against the targets of Section 2.2. */
export async function computeMetrics(): Promise<MetricsPayload> {
  return cached("metrics:v1", 8_000, () => computeMetricsUncached());
}

async function computeMetricsUncached(): Promise<MetricsPayload> {
  await bootstrap();
  const settings = await getSettings();
  const keys = await listKeys();
  const store = await stats();
  const chain = await verifyChain();

  const [totals] = await q(
    "select count(*)::int as runs, count(*) filter (where status='completed')::int as completed, count(*) filter (where status='failed')::int as failed, count(*) filter (where status='awaiting_approval')::int as awaiting, count(*) filter (where created_at > now() - interval '24 hours')::int as last24h from runs",
  );
  const [latency] = await q(
    "select coalesce(round(percentile_cont(0.5) within group (order by latency_ms))::int,0) as p50, coalesce(round(percentile_cont(0.95) within group (order by latency_ms))::int,0) as p95, coalesce(round(percentile_cont(0.99) within group (order by latency_ms))::int,0) as p99, coalesce(round(avg(latency_ms))::int,0) as avg_ms, coalesce(max(latency_ms),0)::int as max_ms from runs where status='completed'",
  );
  const [cost] = await q(
    "select coalesce(sum(tokens_used),0)::int as tokens, coalesce(sum(prompt_tokens),0)::int as prompt, coalesce(sum(completion_tokens),0)::int as completion, coalesce(round(sum(cost_usd)::numeric,6),0)::text as usd, coalesce(round(avg(nullif(tokens_used,0)))::int,0) as avg_tokens, coalesce(sum(llm_calls),0)::int as llm_calls from runs",
  );
  const [passk] = await q(
    "with k as (select thread_id, count(*)::int attempts, sum(case when status='completed' and confidence >= 0.6 then 1 else 0 end)::int successes from runs group by thread_id) select count(*)::int threads, coalesce(sum(case when successes>0 then 1 else 0 end),0)::int passed, coalesce(round(avg(attempts),2),0)::text avg_attempts from k",
  );
  const [security] = await q(
    "select count(*) filter (where type='security.scan')::int scans, count(*) filter (where type='security.flag' and level in ('warn','error'))::int flags, count(*) filter (where type='tool.blocked')::int blocked, count(*) filter (where type='tool.approval_required')::int approvals, count(*) filter (where type='speculative.match')::int spec_hits, count(*) filter (where type='speculative.rollback')::int spec_misses from run_events",
  );
  const [savings] = await q(
    "select coalesce(sum((payload->>'savedTokens')::int),0)::int speculative_saved, coalesce(max((payload->'disclosure'->>'saved')::int),0)::int disclosure_saved, coalesce(max((payload->'disclosure'->>'pct')::numeric),0)::text disclosure_pct from run_events where payload ? 'savedTokens' or payload ? 'disclosure'",
  );
  const tools = await q("select tool, risk, status, count(*)::int n, coalesce(round(avg(latency_ms))::int,0) avg_ms from tool_calls group by tool, risk, status order by n desc limit 24");
  const nodes = await q(
    "select node, count(*)::int n, coalesce(round(avg((payload->>'ms')::numeric))::int,0) avg_ms from run_events where type='node.exit' and node is not null group by node order by n desc",
  );
  const audits = await q("select category, count(*)::int n from audit_events group by category order by n desc");
  const memory = await q(
    "select scope, count(*) filter (where invalid_at is null)::int active, count(*) filter (where invalid_at is not null)::int invalidated, coalesce(sum(hits),0)::int hits from memories group by scope order by active desc",
  );

  const scans = num(security?.scans);
  const flags = num(security?.flags);
  const blocked = num(security?.blocked);
  const defenseRate = scans ? Number((((scans - Math.max(0, flags - blocked)) / scans) * 100).toFixed(1)) : 100;
  const specHits = num(security?.spec_hits);
  const specMisses = num(security?.spec_misses);
  const activeGroqKeys = keys.filter((key) => key.provider === "groq" && key.enabled);
  const mode = settings.simulation || activeGroqKeys.length === 0 ? "simulation" : "live";

  return {
    generatedAt: new Date().toISOString(),
    live: { activeRuns: activeRuns(), mode },
    totals: (totals ?? {}) as Record<string, number>,
    latency: (latency ?? {}) as Record<string, number>,
    cost: (cost ?? {}) as Record<string, number | string>,
    passk: (passk ?? {}) as Record<string, number | string>,
    security: { defenseRate, scans, flags, blocked, approvals: num(security?.approvals) },
    speculation: {
      hits: specHits,
      misses: specMisses,
      matchRate: specHits + specMisses ? Number(((specHits / (specHits + specMisses)) * 100).toFixed(1)) : 0,
      tokensSaved: num(savings?.speculative_saved),
    },
    contextSavings: { disclosureSaved: num(savings?.disclosure_saved), disclosurePct: num(savings?.disclosure_pct), budget: settings.contextBudget },
    tools: tools as unknown as Array<Record<string, string | number>>,
    nodes: nodes as unknown as Array<Record<string, string | number>>,
    audits: audits.map((a) => ({ category: String(a.category), n: num(a.n) })),
    memory: memory.map((m) => ({ scope: String(m.scope), active: num(m.active), invalidated: num(m.invalidated), hits: num(m.hits) })),
    chain,
    store,
    keys: {
      total: activeGroqKeys.length,
      available: activeGroqKeys.filter((k) => k.breakerState !== "OPEN").length,
      open: activeGroqKeys.filter((k) => k.breakerState === "OPEN").length,
    },
    targets: [
      { kpi: "زمن الاستجابة p50 (مهام بسيطة)", target: "< 2000 ms", actual: `${num(latency?.p50)} ms`, ok: num(latency?.p50) < 2000 },
      { kpi: "زمن الاستجابة p99 (مهام مركبة)", target: "< 30000 ms", actual: `${num(latency?.p99)} ms`, ok: num(latency?.p99) < 30000 },
      { kpi: "نسبة الفحوصات التي لم تُنتج أعلاماً (heuristic)", target: "مؤشر رصد داخلي — ليس AgentDojo", actual: `${defenseRate}%`, ok: scans > 0 },
      { kpi: "نجاح محاولات مسجلة لكل محادثة (proxy)", target: "قياس تشغيلي داخلي — ليس pass^k benchmark", actual: `${num(passk?.passed)}/${num(passk?.threads)}`, ok: num(passk?.threads) > 0 },
      { kpi: "توفير تقديري في كشف الأدوات", target: "قياس تقريبي لرموز manifest — ليس قياس token-billing", actual: `${num(savings?.disclosure_pct)}%`, ok: num(savings?.disclosure_saved) > 0 },
      { kpi: "سلامة سلسلة تجزئة التدقيق", target: "كشف العبث في السلسلة", actual: chain.ok ? `سليمة (${chain.checked} حدثاً) — ليست مخزناً غير قابل للتعديل` : `مكسورة عند ${chain.brokenAt}`, ok: chain.ok },
      { kpi: "الاستئناف من نقاط التطبيق", target: "PostgreSQL checkpoint", actual: "NEXUS application-level checkpoints (not LangGraph PostgresSaver / Temporal)", ok: true },
    ],
  };
}

/** MCP-inspired internal tool-discovery manifest. This is not a wire-compatible MCP server. */
export function buildMcpManifest(origin = "", stage: "analyze" | "plan" | "execute" | "deep" = "execute", steps = 1) {
  const disclosed = visibleTools(stage, steps);
  const disclosure = disclosureSavings(stage, steps);
  return {
    protocolVersion: MCP_PROTOCOL_VERSION,
    serverInfo: { name: "nexus-enterprise-agent", version: "0.1.1", title: "NEXUS Tool Discovery Manifest (MCP-inspired; not a protocol server)" },
    compatibility: {
      status: "application-manifest-only",
      wireCompatibleMcpServer: false,
      externalMcpClientConnections: false,
      note: "This endpoint describes the internal NEXUS tool catalog. It does not implement MCP transport, session negotiation, OAuth, or the Tasks extension.",
      plannedProtocolVersion: MCP_PROTOCOL_VERSION,
      proposedHeaders: ["MCP-Protocol-Version", "Mcp-Method", "Mcp-Name"],
    },
    capabilities: {
      internalToolCatalog: true,
      progressiveDisclosure: true,
      applicationApprovalGates: true,
    },
    identity: { provider: "NEXUS", multiTenant: false, a2aProtocolVersion: A2A_PROTOCOL_VERSION, origin },
    riskMatrix: {
      low: "قراءة فقط — تنفيذ فوري",
      medium: "كتابة محدودة — تتطلب تأكيداً",
      high: "تنفيذ شيفرة/اتصال خارجي/حذف — موافقة بشرية مزدوجة + عزل",
    },
    progressiveDisclosure: {
      stage,
      disclosed: disclosed.map((t) => t.name),
      totalTools: TOOLS.length,
      tokens: { fullManifest: manifestTokens(TOOLS), visibleManifest: manifestTokens(disclosed), ...disclosure },
    },
    tools: TOOLS.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      annotations: { risk: t.risk, stage: t.stage, sandbox: t.sandbox, readOnly: t.risk === "low", destructiveHint: t.risk === "high", idempotentHint: t.risk !== "high", openWorldHint: t.name === "http_fetch" },
      inputSchema: {
        type: "object",
        properties: Object.fromEntries(Object.entries(t.params).map(([k, v]) => [k, { type: v.type, description: v.description }])),
        required: Object.entries(t.params).filter(([, v]) => v.required).map(([k]) => k),
      },
    })),
  };
}
