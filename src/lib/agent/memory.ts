// SPDX-License-Identifier: Apache-2.0
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { documents, memories, runs } from "@/db/schema";
import { normalizeArabic } from "./context";
import { estimateTokens } from "./types";

/**
 * Pillar 3 / Section 8 — Long-term memory.
 * Hybrid stack implemented on PostgreSQL:
 *  - Letta/MemGPT-style tiers: core (in-context blocks), recall (conversation),
 *    archival (vector store), procedural (self-rewriting lessons)
 *  - Mem0-style single-pass extraction + fused retrieval (vector + BM25 + entity)
 *  - Graphiti/Zep-style bi-temporal validity (valid_at / invalid_at) so stale
 *    facts are invalidated, never silently deleted
 *  - HippoRAG-style multi-hop expansion over the entity co-occurrence graph
 *  - Sleep-time compute (memory consolidation) during idle periods
 */

export const EMBED_DIM = 192;

const STOPWORDS = new Set(
  "في من على إلى عن مع هذا هذه ذلك تلك التي الذي هو هي كان كانت ان أن أو ثم كل بعض ما لا لم لن قد كما بين عند حين حيث".split(" "),
);

export function embed(text: string): number[] {
  const norm = normalizeArabic(text).toLowerCase();
  const vec = new Array<number>(EMBED_DIM).fill(0);
  const words = norm.split(/[^a-z0-9\u0600-\u06FF]+/).filter((w) => w.length > 1 && !STOPWORDS.has(w));

  const hash = (s: string): number => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  };

  for (const w of words) {
    vec[hash(w) % EMBED_DIM] += 1;
    // char trigrams give robustness for Arabic morphology
    for (let i = 0; i + 3 <= w.length; i += 1) {
      vec[hash(w.slice(i, i + 3)) % EMBED_DIM] += 0.35;
    }
  }
  for (let i = 0; i + 2 <= words.length; i += 1) {
    vec[hash(`${words[i]}_${words[i + 1]}`) % EMBED_DIM] += 0.6;
  }

  const normFactor = Math.sqrt(vec.reduce((a, b) => a + b * b, 0)) || 1;
  return vec.map((v) => Number((v / normFactor).toFixed(5)));
}

export function cosine(a: number[], b: number[]): number {
  if (!a?.length || !b?.length) return 0;
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

function bm25ish(query: string, text: string): number {
  const q = new Set(normalizeArabic(query).toLowerCase().split(" ").filter((w) => w.length > 2));
  const t = normalizeArabic(text).toLowerCase().split(" ").filter((w) => w.length > 2);
  if (!t.length || !q.size) return 0;
  const freq = new Map<string, number>();
  for (const w of t) freq.set(w, (freq.get(w) ?? 0) + 1);
  let score = 0;
  for (const term of q) {
    const f = freq.get(term) ?? 0;
    if (!f) continue;
    score += (f * 2.2) / (f + 1.2 * (1 - 0.3 + 0.3 * (t.length / 60)));
  }
  return Math.min(1, score / Math.max(1, q.size));
}

export function extractEntities(text: string): string[] {
  const latin = text.match(/\b[A-Z][A-Za-z0-9_.\-/]{2,}\b/g) ?? [];
  const known = text.match(
    /\b(MCP|A2A|AAIF|CaMeL|FIDES|Progent|LangGraph|Temporal|Restate|Mem0|Graphiti|Zep|Letta|MemGPT|HippoRAG|RAPTOR|LangMem|Firecracker|E2B|Hyperlight|gVisor|WASM|AgentPRM|GenPRM|PASTE|ACE|GDPR|SOX|NEXUS|Groq|OWASP|NIST|Redis|Postgres|Kubernetes)\b/gi,
  ) ?? [];
  const arabic = text.match(/[\u0600-\u06FF]{4,}(?:\s+[\u0600-\u06FF]{3,}){0,2}/g) ?? [];
  const out = new Set<string>();
  for (const k of known) out.add(k.toUpperCase());
  for (const l of latin) if (l.length < 28) out.add(l);
  for (const a of arabic.slice(0, 6)) out.add(a.trim());
  return Array.from(out).slice(0, 12);
}

export interface RecallOptions {
  scopes?: string[];
  userId?: string;
  k?: number;
  asOf?: Date;
}

export interface RecallHit {
  id: string;
  scope: string;
  kind: string;
  content: string;
  score: number;
  vectorScore: number;
  keywordScore: number;
  entityScore: number;
  validAt: Date;
  invalidAt: Date | null;
}

/** Fused retrieval: vector + BM25 + entity overlap, bi-temporal filtered. */
export async function recall(query: string, opts: RecallOptions = {}): Promise<RecallHit[]> {
  const k = opts.k ?? 5;
  const scopes = opts.scopes ?? ["core", "archival", "recall", "procedural", "summary"];
  const asOf = opts.asOf ?? new Date();

  const keyword = normalizeArabic(query).split(" ").filter((w) => w.length > 2).slice(0, 6);
  const conditions = [
    or(isNull(memories.invalidAt), gt(memories.invalidAt, asOf)),
    lte(memories.validAt, asOf),
    inArray(memories.scope, scopes),
  ];
  if (opts.userId) conditions.push(eq(memories.userId, opts.userId));
  const rows = await db
    .select()
    .from(memories)
    .where(and(...(conditions as ReturnType<typeof eq>[])))
    .orderBy(desc(memories.createdAt))
    .limit(400);

  const qEmbed = embed(query);
  const qEntities = new Set(extractEntities(query).map((e) => e.toLowerCase()));

  const scored = rows.map((row) => {
    const vectorScore = cosine(qEmbed, (row.embedding as number[]) ?? []);
    const keywordScore = bm25ish(query, row.content);
    const rowEntities = ((row.entities as string[]) ?? []).map((e) => e.toLowerCase());
    const overlap = rowEntities.filter((e) => qEntities.has(e)).length;
    const entityScore = qEntities.size ? Math.min(1, overlap / Math.max(1, qEntities.size)) : 0;
    const ageDays = Math.max(0, (Date.now() - row.createdAt.getTime()) / 86_400_000);
    const recency = 1 / (1 + ageDays / 14);
    const score = 0.55 * vectorScore + 0.25 * keywordScore + 0.12 * entityScore + 0.08 * recency;
    return {
      id: row.id,
      scope: row.scope,
      kind: row.kind,
      content: row.content,
      score: Number(score.toFixed(4)),
      vectorScore: Number(vectorScore.toFixed(4)),
      keywordScore: Number(keywordScore.toFixed(4)),
      entityScore: Number(entityScore.toFixed(4)),
      validAt: row.validAt,
      invalidAt: row.invalidAt,
      entities: rowEntities,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  // HippoRAG-style single-hop expansion over the entity co-occurrence graph.
  const top = scored.slice(0, k);
  const seedEntities = new Set(top.flatMap((t) => t.entities).slice(0, 8));
  const hops = scored
    .filter((s) => !top.some((t) => t.id === s.id))
    .filter((s) => s.entities.some((e) => seedEntities.has(e)))
    .slice(0, 2)
    .map((s) => ({ ...s, score: Number((s.score * 0.72).toFixed(4)) }));

  const merged = [...top, ...hops].slice(0, k + 2);
  if (merged.length) {
    const ids = merged.map((m) => m.id);
    await db
      .update(memories)
      .set({ hits: sql`${memories.hits} + 1` })
      .where(inArray(memories.id, ids));
  }
  return merged.map(({ entities: _entities, ...rest }) => rest);
}

export interface RememberOptions {
  scope?: "core" | "recall" | "archival" | "procedural" | "summary";
  kind?: string;
  userId?: string;
  source?: string;
  confidence?: number;
  entities?: string[];
  validAt?: Date;
  invalidateConflicts?: boolean;
}

export async function remember(content: string, opts: RememberOptions = {}): Promise<{ id: string; invalidated: number }> {
  const scope = opts.scope ?? "archival";
  const kind = opts.kind ?? "fact";
  const userId = opts.userId ?? "operator";
  const entities = opts.entities ?? extractEntities(content);
  const embedding = embed(content);

  let invalidated = 0;
  if (opts.invalidateConflicts !== false && scope !== "procedural") {
    // Bi-temporal edge invalidation: same kind + shared entity ⇒ old fact expires.
    const candidates = await db
      .select()
      .from(memories)
      .where(and(eq(memories.scope, scope), eq(memories.kind, kind), eq(memories.userId, userId), isNull(memories.invalidAt)))
      .limit(200);
    const stale = candidates.filter((c) => {
      if (c.content.trim() === content.trim()) return false;
      const ce = ((c.entities as string[]) ?? []).map((e) => e.toLowerCase());
      const shared = ce.filter((e) => entities.map((x) => x.toLowerCase()).includes(e)).length;
      return shared >= 1 && cosine((c.embedding as number[]) ?? [], embedding) > 0.82;
    });
    if (stale.length) {
      await db
        .update(memories)
        .set({ invalidAt: new Date() })
        .where(inArray(memories.id, stale.map((s) => s.id)));
      invalidated = stale.length;
    }
  }

  const [row] = await db
    .insert(memories)
    .values({
      scope,
      kind,
      userId,
      content: content.slice(0, 4000),
      entities,
      embedding,
      confidence: opts.confidence ?? 0.8,
      source: opts.source ?? "agent",
      validAt: opts.validAt ?? new Date(),
    })
    .returning({ id: memories.id });

  return { id: row.id, invalidated };
}

/** Core blocks are always mapped into the system prompt (Letta "RAM" tier). */
export async function coreBlocks(userId = "operator"): Promise<string> {
  const rows = await db
    .select()
    .from(memories)
    .where(and(eq(memories.scope, "core"), eq(memories.userId, userId), isNull(memories.invalidAt)))
    .orderBy(desc(memories.createdAt))
    .limit(12);
  if (!rows.length) return "";
  return rows.map((r) => `- [${r.kind}] ${r.content}`).join("\n");
}

export async function archivalSearch(query: string, k = 4): Promise<Array<{ id: string; title: string; category: string; excerpt: string; score: number }>> {
  const rows = await db.select().from(documents).limit(500);
  const qEmbed = embed(query);
  const scored = rows.map((row) => {
    const vectorScore = cosine(qEmbed, (row.embedding as number[]) ?? []);
    const keywordScore = bm25ish(query, `${row.title} ${row.body}`);
    const titleBoost = bm25ish(query, row.title) * 0.4;
    return { row, score: 0.6 * vectorScore + 0.4 * keywordScore + titleBoost };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k).map(({ row, score }) => {
    const idx = normalizeArabic(row.body).indexOf(normalizeArabic(query).split(" ").filter((w) => w.length > 3)[0] ?? "");
    const start = idx > 40 ? idx - 40 : 0;
    return {
      id: row.id,
      title: row.title,
      category: row.category,
      excerpt: row.body.slice(start, start + 520),
      score: Number(score.toFixed(4)),
    };
  });
}

export async function indexDocument(title: string, body: string, category = "architecture", summary?: string): Promise<string> {
  const [row] = await db
    .insert(documents)
    .values({ title, body, category, summary, embedding: embed(`${title} ${summary ?? ""} ${body}`), tokens: estimateTokens(body) })
    .returning({ id: documents.id });
  return row.id;
}

/**
 * Sleep-time compute / auto-dream: background consolidation that
 * de-duplicates archival memory, builds RAPTOR-style summaries and rewrites
 * procedural memory from recent run experience.
 */
export async function sleepTimeConsolidate(): Promise<{
  merged: number;
  summaries: number;
  lessons: number;
  expired: number;
  ms: number;
}> {
  const started = Date.now();
  let merged = 0;
  let summaries = 0;
  let lessons = 0;
  let expired = 0;

  const archival = await db
    .select()
    .from(memories)
    .where(and(eq(memories.scope, "archival"), isNull(memories.invalidAt)))
    .orderBy(desc(memories.createdAt))
    .limit(400);

  // 1. semantic de-duplication
  const seen: typeof archival = [];
  const duplicates: string[] = [];
  for (const row of archival) {
    const emb = (row.embedding as number[]) ?? [];
    const twin = seen.find((s) => cosine((s.embedding as number[]) ?? [], emb) > 0.95);
    if (twin) duplicates.push(row.id);
    else seen.push(row);
  }
  if (duplicates.length) {
    await db.update(memories).set({ invalidAt: new Date() }).where(inArray(memories.id, duplicates));
    merged = duplicates.length;
  }

  // 2. expire stale recall entries (bi-temporal hygiene)
  const cutoff = new Date(Date.now() - 30 * 86_400_000);
  const stale = await db
    .select({ id: memories.id })
    .from(memories)
    .where(and(eq(memories.scope, "recall"), isNull(memories.invalidAt), sql`${memories.createdAt} < ${cutoff}`))
    .limit(500);
  if (stale.length) {
    await db.update(memories).set({ invalidAt: new Date() }).where(inArray(memories.id, stale.map((s) => s.id)));
    expired = stale.length;
  }

  // 3. RAPTOR-style hierarchical summary of the last recall window
  const recent = await db
    .select()
    .from(memories)
    .where(and(eq(memories.scope, "recall"), isNull(memories.invalidAt)))
    .orderBy(desc(memories.createdAt))
    .limit(30);
  if (recent.length >= 5) {
    const digest = recent
      .slice(0, 12)
      .map((r) => r.content)
      .join(" | ")
      .slice(0, 1200);
    const already = await db
      .select({ id: memories.id })
      .from(memories)
      .where(and(eq(memories.scope, "summary"), sql`${memories.createdAt} > ${new Date(Date.now() - 3_600_000)}`))
      .limit(1);
    if (!already.length) {
      await remember(`ملخص هرمي لآخر ${recent.length} تفاعلاً: ${digest}`, { scope: "summary", kind: "raptor", source: "sleep-time" });
      summaries = 1;
    }
  }

  // 4. procedural memory: mine recent runs for reusable lessons
  const recentRuns = await db
    .select({ id: runs.id, title: runs.title, answer: runs.answer, confidence: runs.confidence, mode: runs.mode })
    .from(runs)
    .where(sql`${runs.status} = 'completed'`)
    .orderBy(desc(runs.updatedAt))
    .limit(6);
  for (const run of recentRuns) {
    const text = `${run.title} ${run.answer ?? ""}`;
    if (text.length < 60) continue;
    const existing = await db
      .select({ id: memories.id })
      .from(memories)
      .where(and(eq(memories.scope, "procedural"), sql`${memories.content} like ${`%${run.id}%`}`))
      .limit(1);
    if (existing.length) continue;
    await remember(
      `درس إجرائي من التشغيل ${run.id}: نمط "${run.mode}" على مهمة «${run.title}» حقق ثقة ${run.confidence.toFixed(2)} — أعد استخدام تسلسل الأدوات نفسه للمهام المشابهة.`,
      { scope: "procedural", kind: "lesson", source: "sleep-time", confidence: Math.min(0.95, run.confidence + 0.05) },
    );
    lessons += 1;
  }

  return { merged, summaries, lessons, expired, ms: Date.now() - started };
}

/** GDPR Article 17 — right to erasure across memory tiers + run payloads. */
export async function forgetUser(userId: string): Promise<{ memories: number; runs: number }> {
  const memDel = await db.delete(memories).where(eq(memories.userId, userId)).returning({ id: memories.id });
  const runRows = await db.select({ id: runs.id }).from(runs).where(eq(runs.userId, userId));
  if (runRows.length) {
    await db
      .update(runs)
      .set({ input: "[REDACTED — GDPR Art.17]", answer: "[REDACTED — GDPR Art.17]", title: "طلب منسي", state: null })
      .where(sql`${runs.userId} = ${userId}`);
  }
  return { memories: memDel.length, runs: runRows.length };
}

export async function memoryStats(): Promise<Array<{ scope: string; active: number; invalidated: number }>> {
  const rows = await db
    .select({
      scope: memories.scope,
      active: sql<number>`count(*) filter (where ${memories.invalidAt} is null)::int`,
      invalidated: sql<number>`count(*) filter (where ${memories.invalidAt} is not null)::int`,
    })
    .from(memories)
    .groupBy(memories.scope);
  return rows.map((r) => ({ scope: r.scope, active: Number(r.active), invalidated: Number(r.invalidated) }));
}
