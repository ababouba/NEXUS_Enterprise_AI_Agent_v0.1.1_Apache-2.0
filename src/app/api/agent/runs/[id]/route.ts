// SPDX-License-Identifier: Apache-2.0
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { checkpoints, debateMessages, runs } from "@/db/schema";
import { cancelRun, getRun } from "@/lib/agent/runner";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  setRequestContext(req, "run");
  const { id } = await ctx.params;
  const detail = await getRun(id);
  if (!detail) return guardJson({ error: "التشغيل غير موجود" }, { status: 404 });
  const debate = await db.select().from(debateMessages).where(eq(debateMessages.runId, id)).orderBy(debateMessages.round);
  return guardJson({ ...detail, debate });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  setRequestContext(req, "run");
  const { id } = await ctx.params;
  await cancelRun(id);
  const remaining = await db.select({ id: checkpoints.id }).from(checkpoints).where(eq(checkpoints.runId, id));
  return guardJson({ ok: true, cancelled: id, checkpoints: remaining.length });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  setRequestContext(req, "run");
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { title?: string };
  if (body.title) {
    await db.update(runs).set({ title: String(body.title).slice(0, 160) }).where(eq(runs.id, id));
  }
  const [run] = await db.select().from(runs).where(eq(runs.id, id)).limit(1);
  return guardJson({ ok: true, run });
}
