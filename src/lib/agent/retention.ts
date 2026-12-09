// SPDX-License-Identifier: Apache-2.0
import { and, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, checkpoints, memories, runEvents, runs, toolCalls } from "@/db/schema";
import { recordAudit } from "./audit";

/**
 * Retention & housekeeping (production hygiene).
 *
 * Keeps the operational tables bounded: heavy blobs (checkpoint state, event
 * payloads, expired memories) are pruned on a schedule, while the audit trail
 * is retained for compliance (and is append-only by design).
 */

export interface RetentionResult {
  runsPruned: number;
  eventsPruned: number;
  checkpointsPruned: number;
  toolCallsPruned: number;
  memoriesExpired: number;
  bytesFreedEstimate: number;
  ms: number;
}

export async function applyRetention(opts: { days?: number; keepAuditDays?: number } = {}): Promise<RetentionResult> {
  const started = Date.now();
  const days = Math.max(1, opts.days ?? 30);
  const keepAuditDays = Math.max(30, opts.keepAuditDays ?? 365);
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const auditCutoff = new Date(Date.now() - keepAuditDays * 86_400_000);

  // 1. old runs → keep the row (for aggregates) but drop the heavy blobs
  const oldRuns = await db
    .select({ id: runs.id })
    .from(runs)
    .where(sql`${runs.createdAt} < ${cutoff}`)
    .limit(500);
  let bytesFreed = 0;
  for (const run of oldRuns) {
    const [row] = await db
      .select({ size: sql<number>`pg_column_size(${runs.state})` })
      .from(runs)
      .where(sql`${runs.id} = ${run.id}`)
      .limit(1);
    bytesFreed += Number(row?.size ?? 0);
    await db
      .update(runs)
      .set({ state: null, interruptPayload: null })
      .where(sql`${runs.id} = ${run.id}`);
  }

  // 2. checkpoint states of pruned runs
  const checkpointRows = await db
    .select({ id: checkpoints.id, size: sql<number>`pg_column_size(${checkpoints.state})` })
    .from(checkpoints)
    .where(sql`${checkpoints.createdAt} < ${cutoff}`)
    .limit(1000);
  if (checkpointRows.length) {
    bytesFreed += checkpointRows.reduce((a, c) => a + Number(c.size ?? 0), 0);
    await db.delete(checkpoints).where(sql`${checkpoints.id} = any(${checkpointRows.map((c) => c.id)})`);
  }

  // 3. events of old runs (keep recent events)
  const eventRows = await db
    .select({ id: runEvents.id })
    .from(runEvents)
    .where(sql`${runEvents.createdAt} < ${cutoff}`)
    .limit(4000);
  if (eventRows.length) {
    await db.delete(runEvents).where(sql`${runEvents.id} = any(${eventRows.map((e) => e.id)})`);
  }

  // 4. tool calls of old runs
  const toolRows = await db
    .select({ id: toolCalls.id })
    .from(toolCalls)
    .where(sql`${toolCalls.createdAt} < ${cutoff}`)
    .limit(4000);
  if (toolRows.length) {
    await db.delete(toolCalls).where(sql`${toolCalls.id} = any(${toolRows.map((t) => t.id)})`);
  }

  // 5. expired memories older than the window (bi-temporal: invalidAt is enough)
  const memRows = await db
    .select({ id: memories.id })
    .from(memories)
    .where(and(isNotNull(memories.invalidAt), lt(memories.invalidAt, cutoff)))
    .limit(2000);
  let memoriesExpired = 0;
  if (memRows.length) {
    const ids = memRows.map((m) => m.id);
    await db.delete(memories).where(inArray(memories.id, ids));
    memoriesExpired = ids.length;
  }

  // 6. audit trail: keep the compliance window, prune beyond it
  const auditRows = await db
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(sql`${auditEvents.createdAt} < ${auditCutoff}`)
    .limit(5000);
  if (auditRows.length) {
    await db.delete(auditEvents).where(sql`${auditEvents.id} = any(${auditRows.map((a) => a.id)})`);
  }

  const result: RetentionResult = {
    runsPruned: oldRuns.length,
    eventsPruned: eventRows.length,
    checkpointsPruned: checkpointRows.length,
    toolCallsPruned: toolRows.length,
    memoriesExpired,
    bytesFreedEstimate: bytesFreed,
    ms: Date.now() - started,
  };

  await recordAudit({
    actor: "retention-worker",
    action: "apply_retention",
    category: "governance",
    input: `days=${days} keepAuditDays=${keepAuditDays}`,
    output: JSON.stringify(result),
    reasoning: "صيانة دورية: تقليص الأوزان الثقيلة (checkpoint state، أحداث قديمة، ذكريات مبطلة) مع الاحتفاظ بسجل التدقيق ضمن نافذة الامتثال.",
    confidence: 1,
  });

  return result;
}
