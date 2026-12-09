// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

/**
 * Prompt-cache awareness (latency + cost lever).
 *
 * Groq caches identical prompt prefixes server-side, but only if the prefix is
 * byte-identical and reasonably large. Our context layer order is deterministic,
 * so the system block stays stable across turns while the volatile part (the
 * task + observations) changes.
 *
 * This module measures prefix stability and exposes it in the metrics so we can
 * prove how much of each request is cacheable.
 */

export interface CacheInsight {
  totalChars: number;
  systemChars: number;
  prefixHash: string;
  stableRatio: number;
  volatileTailChars: number;
  hint: string;
}

export function systemBlock(systemPrompt: string): string {
  // The identity/instruction layer is the stable prefix.
  const marker = "### [L2]";
  const idx = systemPrompt.indexOf(marker);
  if (idx < 0) return systemPrompt.slice(0, Math.floor(systemPrompt.length * 0.4));
  return systemPrompt.slice(0, idx);
}

export function analyzePrompt(systemPrompt: string, volatileTail: string): CacheInsight {
  const stable = systemBlock(systemPrompt);
  const total = systemPrompt.length + volatileTail.length;
  const ratio = total > 0 ? stable.length / total : 0;
  return {
    totalChars: total,
    systemChars: stable.length,
    prefixHash: createHash("sha256").update(stable).digest("hex").slice(0, 12),
    stableRatio: Number(ratio.toFixed(3)),
    volatileTailChars: Math.max(0, total - stable.length),
    hint:
      ratio > 0.5
        ? "بادئة ثابتة كبيرة — يستفيد من prompt caching على خادم Groq (انخفاض كلفة وزمن)"
        : "بادئة متغيرة — رتّب الرسائل بحيث تبقى التعليمات النظامية ثابتة لرفع命中率 الكاش",
  };
}

/**
 * Reorder chat messages so the stable system block comes first and identical
 * prefixes stay byte-identical (required for server-side prefix caching).
 */
export function orderForCaching<T extends { role: string; content: string }>(messages: T[]): T[] {
  const system = messages.filter((m) => m.role === "system");
  const rest = messages.filter((m) => m.role !== "system");
  return [...system, ...rest];
}
