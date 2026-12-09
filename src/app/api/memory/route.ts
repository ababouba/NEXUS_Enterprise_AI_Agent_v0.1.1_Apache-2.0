// SPDX-License-Identifier: Apache-2.0
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { memories } from "@/db/schema";
import { bootstrap } from "@/lib/agent/config";
import { coreBlocks, forgetUser, memoryStats, recall, remember } from "@/lib/agent/memory";
import { recordAudit } from "@/lib/agent/audit";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  setRequestContext(req, "memory");
  await bootstrap();
  const url = new URL(req.url);
  const q = url.searchParams.get("q")?.trim();
  const k = Math.min(20, Number(url.searchParams.get("k") ?? 6));
  const scope = url.searchParams.get("scope") ?? undefined;
  const userId = url.searchParams.get("userId") ?? undefined;

  if (q) {
    const hits = await recall(q, { k, scopes: scope ? [scope] : undefined, userId });
    return guardJson({ query: q, hits, fusion: "0.55·vector + 0.25·bm25 + 0.12·entity + 0.08·recency" });
  }

  const rows = await db
    .select({
      id: memories.id,
      scope: memories.scope,
      kind: memories.kind,
      content: memories.content,
      confidence: memories.confidence,
      hits: memories.hits,
      source: memories.source,
      validAt: memories.validAt,
      invalidAt: memories.invalidAt,
      createdAt: memories.createdAt,
    })
    .from(memories)
    .where(scope ? eq(memories.scope, scope) : sql`true`)
    .orderBy(desc(memories.createdAt))
    .limit(120);

  return guardJson({ memories: rows, stats: await memoryStats(), core: await coreBlocks(userId ?? "operator") });
}

export async function POST(req: Request) {
  setRequestContext(req, "memory");
  await bootstrap();
  const body = (await req.json()) as { content?: string; scope?: "core" | "recall" | "archival" | "procedural" | "summary"; kind?: string; userId?: string };
  if (!body.content?.trim()) return guardJson({ error: "حقل content مطلوب" }, { status: 400 });
  const result = await remember(body.content, {
    scope: body.scope ?? "archival",
    kind: body.kind ?? "fact",
    userId: body.userId ?? "operator",
    source: "operator",
  });
  await recordAudit({
    actor: `human:${body.userId ?? "operator"}`,
    action: "memory_manual_write",
    category: "memory",
    input: body.content.slice(0, 600),
    output: `id=${result.id} invalidated=${result.invalidated}`,
    reasoning: "كتابة يدوية إلى الذاكرة طويلة المدى مع إبطال الحقائق المتعارضة زمنياً",
    confidence: 1,
  });
  return guardJson(result, { status: 201 });
}

/** GDPR Article 17 — right to erasure. */
export async function DELETE(req: Request) {
  setRequestContext(req, "memory");
  const url = new URL(req.url);
  const userId = url.searchParams.get("userId") ?? "operator";
  const result = await forgetUser(userId);
  await recordAudit({
    actor: `human:${userId}`,
    action: "gdpr_right_to_erasure",
    category: "governance",
    input: `userId=${userId}`,
    output: `memories=${result.memories} runs_redacted=${result.runs}`,
    reasoning: "حذف بيانات المستخدم من الذاكرة وتنكير (redaction) بيانات التشغيلات امتثالاً لـ GDPR Art.17",
    confidence: 1,
    userConsent: "granted",
  });
  return guardJson({ ok: true, ...result });
}
