// SPDX-License-Identifier: Apache-2.0
import { fetchGroqModels } from "@/lib/agent/llm";
import { bootstrap, getSettings, updateSettings } from "@/lib/agent/config";
import { recordAudit } from "@/lib/agent/audit";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET  /api/models → live call to https://api.groq.com/openai/v1/models
 * POST /api/models → auto-assign AgentConfig to the account's real chat models
 *                    (prevents 404 model_not_found from locking the breaker).
 */
export async function GET(req: Request) {
  setRequestContext(req, "models");
  await bootstrap();
  return guardJson(await fetchGroqModels());
}

export async function POST(req: Request) {
  setRequestContext(req, "models");
  await bootstrap();
  const live = await fetchGroqModels();
  if (!live.ok) return guardJson({ ok: false, error: live.error, status: live.status }, { status: 502 });
  const settings = await getSettings();
  const chat = live.chatModels;
  const patch = {
    primaryModel: chat[0] ?? settings.primaryModel,
    reasoningModel: chat[0] ?? settings.reasoningModel,
    fallbackModel: chat[1] ?? chat[0] ?? settings.fallbackModel,
    fastModel: chat[chat.length - 1] ?? chat[0] ?? settings.fastModel,
    guardModel: live.guardModels[0] ?? settings.guardModel,
    simulation: false,
  };
  const next = await updateSettings(patch);
  await recordAudit({
    actor: "human:operator",
    action: "auto_assign_live_models",
    category: "governance",
    input: `live_models=${chat.join(",")}`,
    output: `primary=${next.primaryModel} fallback=${next.fallbackModel} fast=${next.fastModel} guard=${next.guardModel}`,
    reasoning: "مزامنة سلسلة النماذج مع القائمة الحقيقية لحساب Groq لمنع 404 model_not_found وإيقاف التدهور إلى المحاكاة",
    confidence: 1,
    userConsent: "granted",
  });
  return guardJson({ ok: true, settings: next, live });
}
