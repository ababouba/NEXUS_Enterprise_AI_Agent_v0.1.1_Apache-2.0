// SPDX-License-Identifier: Apache-2.0
import { listRuns, startRun } from "@/lib/agent/runner";
import type { AgentMode } from "@/lib/agent/types";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MODES: AgentMode[] = ["auto", "react", "plan_execute", "tot", "debate"];

export async function POST(req: Request) {
  setRequestContext(req, "runs");
  try {
    const body = (await req.json()) as { input?: string; mode?: AgentMode; threadId?: string; userId?: string; title?: string };
    const input = (body.input ?? "").trim();
    if (!input) return guardJson({ error: "حقل input مطلوب" }, { status: 400 });
    if (input.length > 4000) return guardJson({ error: "المهمة أطول من 4000 حرف" }, { status: 400 });
    const mode = MODES.includes(body.mode as AgentMode) ? (body.mode as AgentMode) : "auto";
    const result = await startRun({
      input,
      mode,
      threadId: body.threadId,
      userId: body.userId ?? "operator",
      title: body.title,
    });
    return guardJson(result, { status: 201 });
  } catch (err) {
    return guardJson({ error: String(err) }, { status: 500 });
  }
}

export async function GET(req: Request) {
  setRequestContext(req, "runs");
  const url = new URL(req.url);
  const limit = Math.min(100, Number(url.searchParams.get("limit") ?? 40));
  const rows = await listRuns(limit);
  return guardJson({ runs: rows });
}
