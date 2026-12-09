// SPDX-License-Identifier: Apache-2.0
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { runs } from "@/db/schema";
import { listThreads } from "@/lib/agent/runner";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Conversations ("threads"). Every run belongs to a thread; the thread history
 * is injected into the short-term-memory context layer on each new turn.
 *  GET /api/agent/threads            → all conversations
 *  GET /api/agent/threads?id=<uuid>  → one conversation with its turns
 */
export async function GET(req: Request) {
  setRequestContext(req, "threads");
  const url = new URL(req.url);
  const threadId = url.searchParams.get("id");

  if (threadId) {
    const threadRuns = await db
      .select({
        id: runs.id,
        title: runs.title,
        status: runs.status,
        mode: runs.mode,
        confidence: runs.confidence,
        tokensUsed: runs.tokensUsed,
        costUsd: runs.costUsd,
        latencyMs: runs.latencyMs,
        steps: runs.steps,
        riskLevel: runs.riskLevel,
        answer: runs.answer,
        input: runs.input,
        createdAt: runs.createdAt,
      })
      .from(runs)
      .where(eq(runs.threadId, threadId))
      .orderBy(desc(runs.createdAt))
      .limit(60);
    const threads = await listThreads(100);
    return guardJson({ thread: threads.find((t) => t.threadId === threadId) ?? null, runs: threadRuns });
  }

  const limit = Math.min(100, Number(url.searchParams.get("limit") ?? 50));
  return guardJson({ threads: await listThreads(limit) });
}
