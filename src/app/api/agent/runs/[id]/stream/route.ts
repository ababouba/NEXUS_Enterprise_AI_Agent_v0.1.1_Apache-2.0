// SPDX-License-Identifier: Apache-2.0
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { runEvents, runs } from "@/db/schema";
import { closeChannel, subscribe } from "@/lib/agent/bus";
import { ensureSeq } from "@/lib/agent/runner";
import { setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TERMINAL = new Set(["completed", "failed", "cancelled"]);

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  setRequestContext(req, "stream");
  const { id } = await ctx.params;
  await ensureSeq(id);
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let lastSeq = 0;
      const startedAt = Date.now();

      const send = (name: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        clearInterval(poll);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      // 1. replay the persisted journal (durable across restarts)
      const persisted = await db
        .select()
        .from(runEvents)
        .where(eq(runEvents.runId, id))
        .orderBy(asc(runEvents.seq))
        .limit(2000);
      for (const row of persisted) {
        send("event", {
          runId: id,
          seq: row.seq,
          type: row.type,
          node: row.node,
          level: row.level,
          title: row.title,
          detail: row.detail,
          payload: row.payload,
          ts: row.createdAt.getTime(),
        });
        lastSeq = Math.max(lastSeq, row.seq);
      }

      // 2. tail live events from the in-process bus
      const unsubscribe = subscribe(id, (event) => {
        if (event.title === "__close__") return;
        if (event.seq <= lastSeq) return;
        lastSeq = event.seq;
        send("event", event);
      });

      const heartbeat = setInterval(() => {
        if (!closed) controller.enqueue(encoder.encode(": ping\n\n"));
      }, 15000);

      const snapshot = async () => {
        const [run] = await db.select().from(runs).where(eq(runs.id, id)).limit(1);
        if (!run) {
          send("snapshot", { missing: true });
          cleanup();
          return;
        }
        send("snapshot", {
          id: run.id,
          status: run.status,
          answer: run.answer,
          confidence: run.confidence,
          tokensUsed: run.tokensUsed,
          costUsd: run.costUsd,
          latencyMs: run.latencyMs,
          llmCalls: run.llmCalls,
          steps: run.steps,
          currentNode: run.currentNode,
          riskLevel: run.riskLevel,
          mode: run.mode,
          error: run.error,
          interrupt: run.interruptPayload,
        });
        if (TERMINAL.has(run.status) || run.status === "awaiting_approval") {
          if (run.status === "awaiting_approval") closeChannel(id);
          cleanup();
        }
        if (Date.now() - startedAt > 280_000) cleanup();
      };

      const poll = setInterval(() => {
        void snapshot();
      }, 600);

      req.signal.addEventListener("abort", cleanup);
      await snapshot();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
