// SPDX-License-Identifier: Apache-2.0
import { resumeRun } from "@/lib/agent/runner";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  setRequestContext(req, "resume");
  const { id } = await ctx.params;
  try {
    const body = (await req.json()) as { decision?: "approve" | "deny" | "edit"; note?: string; args?: Record<string, unknown>; decidedBy?: string };
    if (!body.decision) return guardJson({ error: "حقل decision مطلوب (approve | deny | edit)" }, { status: 400 });
    if (!["approve", "deny", "edit"].includes(body.decision)) {
      return guardJson({ error: "قرار غير معروف" }, { status: 400 });
    }
    const result = await resumeRun(id, { decision: body.decision, note: body.note, args: body.args, decidedBy: body.decidedBy ?? "operator" });
    return guardJson(result);
  } catch (err) {
    return guardJson({ error: String(err) }, { status: 409 });
  }
}
