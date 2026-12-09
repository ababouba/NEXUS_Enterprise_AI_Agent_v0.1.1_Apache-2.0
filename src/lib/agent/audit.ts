// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents } from "@/db/schema";

/**
 * Layer 7 — Decision Audit Trail (Section 5.7).
 * Append-only, hash-chained (tamper-evident), exportable for GDPR / SOX /
 * EU AI Act high-risk system documentation.
 */

export interface AuditEntry {
  runId?: string | null;
  actor: string;
  action: string;
  category?: "decision" | "security" | "tool" | "memory" | "governance" | "system";
  input?: string;
  output?: string;
  reasoning?: string;
  confidence?: number;
  tools?: string[];
  stateBefore?: Record<string, unknown> | null;
  stateAfter?: Record<string, unknown> | null;
  userConsent?: string;
}

function hashOf(parts: Array<string | number | null | undefined>): string {
  return createHash("sha256").update(parts.map((p) => String(p ?? "")).join("|")).digest("hex");
}

let writeQueue: Promise<unknown> = Promise.resolve();

/** Serialised appends — concurrent writers would otherwise fork the hash chain. */
export function recordAudit(entry: AuditEntry): Promise<{ id: string; hash: string; seq: number }> {
  const task = writeQueue.then(
    () => writeAudit(entry),
    () => writeAudit(entry),
  );
  writeQueue = task.catch(() => undefined);
  return task;
}

async function writeAudit(entry: AuditEntry): Promise<{ id: string; hash: string; seq: number }> {
  const last = await db.select({ hash: auditEvents.hash, seq: auditEvents.seq }).from(auditEvents).orderBy(desc(auditEvents.seq)).limit(1);
  const seq = (last[0]?.seq ?? 0) + 1;
  const prevHash = last[0]?.hash ?? "GENESIS";
  const category = entry.category ?? "decision";
  const hash = hashOf([prevHash, seq, entry.actor, entry.action, category, entry.input, entry.output]);
  const [row] = await db
    .insert(auditEvents)
    .values({
      runId: entry.runId ?? null,
      seq,
      actor: entry.actor,
      action: entry.action,
      category,
      input: entry.input?.slice(0, 4000) ?? null,
      output: entry.output?.slice(0, 4000) ?? null,
      reasoning: entry.reasoning?.slice(0, 4000) ?? null,
      confidence: entry.confidence ?? 0,
      tools: entry.tools ?? [],
      stateBefore: entry.stateBefore ?? null,
      stateAfter: entry.stateAfter ?? null,
      userConsent: entry.userConsent ?? null,
      prevHash,
      hash,
    })
    .returning({ id: auditEvents.id, hash: auditEvents.hash, seq: auditEvents.seq });
  return row;
}

export async function listAudit(opts: { runId?: string; category?: string; limit?: number } = {}) {
  const conditions = [];
  if (opts.runId) conditions.push(eq(auditEvents.runId, opts.runId));
  if (opts.category) conditions.push(eq(auditEvents.category, opts.category));
  const rows = await db
    .select()
    .from(auditEvents)
    .where(conditions.length ? and(...conditions) : sql`true`)
    .orderBy(desc(auditEvents.seq))
    .limit(opts.limit ?? 120);
  return rows;
}

/** Recompute the chain and report the first divergence (tamper evidence). */
export async function verifyChain(): Promise<{ ok: boolean; checked: number; brokenAt?: number; genesis: string }> {
  const rows = await db.select().from(auditEvents).orderBy(sql`${auditEvents.seq} asc`).limit(5000);
  let prev = "GENESIS";
  for (const row of rows) {
    if (row.prevHash !== prev) return { ok: false, checked: rows.length, brokenAt: row.seq, genesis: "GENESIS" };
    const expected = hashOf([row.prevHash, row.seq, row.actor, row.action, row.category, row.input, row.output]);
    if (expected !== row.hash) return { ok: false, checked: rows.length, brokenAt: row.seq, genesis: "GENESIS" };
    prev = row.hash;
  }
  return { ok: true, checked: rows.length, genesis: "GENESIS" };
}

export async function exportAudit(format: "json" | "csv", runId?: string): Promise<string> {
  const rows = await listAudit({ runId, limit: 5000 });
  if (format === "json") return JSON.stringify(rows, null, 2);
  const header = ["seq", "created_at", "actor", "action", "category", "confidence", "tools", "input", "output", "reasoning", "user_consent", "hash", "prev_hash"];
  const escape = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""').replace(/\n/g, " ")}"`;
  const lines = rows.map((r) =>
    [r.seq, r.createdAt.toISOString(), r.actor, r.action, r.category, r.confidence, (r.tools ?? []).join(";"), r.input, r.output, r.reasoning, r.userConsent, r.hash, r.prevHash]
      .map(escape)
      .join(","),
  );
  return [header.join(","), ...lines].join("\n");
}
