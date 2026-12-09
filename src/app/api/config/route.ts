// SPDX-License-Identifier: Apache-2.0
import { bootstrap, getSettings, listKeys, stats, updateSettings, type SettingsPatch } from "@/lib/agent/config";
import { MODEL_CATALOG } from "@/lib/agent/llm";
import { recordAudit } from "@/lib/agent/audit";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  setRequestContext(req, "config");
  const boot = await bootstrap();
  const settings = await getSettings();
  const keys = await listKeys();
  const store = await stats();
  return guardJson({
    settings,
    keys,
    models: MODEL_CATALOG,
    store,
    boot,
    mode: settings.simulation || !keys.some((key) => key.enabled && key.provider === "groq") ? "simulation" : "live",
    env: {
      groqApiKey: Boolean(process.env.GROQ_API_KEY),
      groqApiKeys: Boolean(process.env.GROQ_API_KEYS),
      databaseUrlPresent: Boolean(process.env.DATABASE_URL),
    },
  });
}

export async function PUT(req: Request) {
  setRequestContext(req, "config");
  await bootstrap();
  const before = await getSettings();
  const body = (await req.json()) as SettingsPatch & { resetBreakers?: boolean };
  const { resetBreakers: _reset, ...patch } = body;
  const numeric: Array<keyof SettingsPatch & string> = [
    "temperature",
    "maxTokens",
    "topP",
    "contextBudget",
    "tokensPerMinute",
    "maxSteps",
    "maxDebateRounds",
    "beamWidth",
    "confidenceThreshold",
  ];
  for (const key of numeric) {
    const value = patch[key];
    if (typeof value === "string") (patch as Record<string, unknown>)[key] = Number(value);
  }
  if (typeof patch.temperature === "number") patch.temperature = Math.max(0, Math.min(2, patch.temperature));
  if (typeof patch.maxSteps === "number") patch.maxSteps = Math.max(1, Math.min(60, patch.maxSteps));
  if (typeof patch.contextBudget === "number") patch.contextBudget = Math.max(2000, Math.min(200_000, patch.contextBudget));
  if (typeof patch.tokensPerMinute === "number") patch.tokensPerMinute = Math.max(1000, Math.min(1_000_000, patch.tokensPerMinute));

  const next = await updateSettings(patch);
  await recordAudit({
    actor: "human:operator",
    action: "update_agent_config",
    category: "governance",
    input: JSON.stringify(patch).slice(0, 900),
    output: `primary=${next.primaryModel} fallback=${next.fallbackModel} budget=${next.contextBudget} maxSteps=${next.maxSteps}`,
    reasoning: "تعديل AgentConfig (النماذج، الميزانيات، السياسات) — يُدقّق امتثالاً لـ SOX/EU AI Act",
    confidence: 1,
    stateBefore: { primaryModel: before.primaryModel, contextBudget: before.contextBudget, maxSteps: before.maxSteps },
    stateAfter: { primaryModel: next.primaryModel, contextBudget: next.contextBudget, maxSteps: next.maxSteps },
    userConsent: "granted",
  });
  return guardJson({ ok: true, settings: next });
}
