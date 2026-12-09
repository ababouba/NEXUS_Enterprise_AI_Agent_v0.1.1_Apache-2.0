// SPDX-License-Identifier: Apache-2.0
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { checkpoints } from "@/db/schema";
import { branchFromCheckpoint } from "@/lib/agent/runner";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET → checkpoint list for a run. POST → git-like branch / time-travel. */
export async function GET(req: Request) {
  setRequestContext(req, "branch");
  const url = new URL(req.url);
  const runId = url.searchParams.get("runId");
  if (!runId) return guardJson({ error: "runId مطلوب" }, { status: 400 });
  const rows = await db.select().from(checkpoints).where(eq(checkpoints.runId, runId)).orderBy(desc(checkpoints.seq)).limit(80);
  return guardJson({ checkpoints: rows });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  setRequestContext(req, "branch");
  const { id } = await ctx.params;
  try {
    const body = (await req.json().catch(() => ({}))) as { task?: string; mode?: "react" | "plan_execute" | "tot" | "debate" | "auto" };
    const result = await branchFromCheckpoint(id, body);
    return guardJson(result, { status: 201 });
  } catch (err) {
    return guardJson({ error: String(err) }, { status: 400 });
  }
}
