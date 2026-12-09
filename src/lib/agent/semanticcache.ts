// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { normalizeArabic } from "./context";

/**
 * Semantic-ish response cache (deterministic, no extra model call).
 *
 * Identical or near-identical questions are common in enterprise usage
 * ("what is MCP?" asked by three operators in a row). Caching the verified
 * answer removes the LLM round-trip entirely and makes repeat questions
 * instant.
 *
 * Safety: only successful runs with sufficient confidence are cached, and the
 * cache key includes the agent mode + model chain so a configuration change
 * invalidates entries.
 */

interface CacheEntry {
  key: string;
  answer: string;
  confidence: number;
  createdAt: number;
  hits: number;
  model: string;
  toolsUsed: string[];
}

const entries = new Map<string, CacheEntry>();
const MAX_ENTRIES = 500;
const TTL_MS = 30 * 60_000;

function normalize(text: string): string {
  return normalizeArabic(text)
    .toLowerCase()
    .replace(/[؟?!.،,:؛;"'`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Jaccard similarity on token sets — catches paraphrases, not just copies. */
function similarity(a: string, b: string): number {
  const ta = new Set(normalize(a).split(" ").filter((w) => w.length > 2));
  const tb = new Set(normalize(b).split(" ").filter((w) => w.length > 2));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  return inter / (ta.size + tb.size - inter);
}

export function cacheKey(task: string, mode: string, modelChain: string): string {
  return createHash("sha256").update(`${normalize(task)}|${mode}|${modelChain}`).digest("hex");
}

export function lookup(task: string, mode: string, modelChain: string, threshold = 0.92): CacheEntry | null {
  const now = Date.now();
  const key = cacheKey(task, mode, modelChain);
  const exact = entries.get(key);
  if (exact && now - exact.createdAt < TTL_MS) {
    exact.hits += 1;
    return exact;
  }
  // near-match scan (small map, cheap)
  let best: CacheEntry | null = null;
  let bestScore = 0;
  for (const [k, v] of entries) {
    if (!k.endsWith(modelChain)) continue;
    if (now - v.createdAt > TTL_MS) continue;
    const score = similarity(task, v.answer) * 0.2 + similarity(task, k.split("|")[0]) * 0.8;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  if (best && bestScore >= threshold) {
    best.hits += 1;
    return best;
  }
  return null;
}

export function store(task: string, mode: string, modelChain: string, answer: string, confidence: number, model: string, toolsUsed: string[]): void {
  if (!answer || answer.length < 40) return;
  if (confidence < 0.55) return;
  const key = cacheKey(task, mode, modelChain);
  entries.set(key, { key, answer, confidence, createdAt: Date.now(), hits: 0, model, toolsUsed });
  if (entries.size > MAX_ENTRIES) {
    const oldest = Array.from(entries.values()).sort((a, b) => a.createdAt - b.createdAt)[0];
    if (oldest) entries.delete(oldest.key);
  }
}

export function invalidateAll(): void {
  entries.clear();
}

export function stats(): { entries: number; hits: number; hitRate: number } {
  let hits = 0;
  for (const e of entries.values()) hits += e.hits;
  return { entries: entries.size, hits, hitRate: entries.size ? Number(((hits / (hits + entries.size)) * 100).toFixed(1)) : 0 };
}
