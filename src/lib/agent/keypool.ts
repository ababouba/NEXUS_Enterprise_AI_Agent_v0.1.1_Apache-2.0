// SPDX-License-Identifier: Apache-2.0

export interface KeyCandidate {
  id: string;
  provider: string;
  enabled: boolean;
  priority: number;
  lastUsedAt: Date | null;
}

/**
 * Order eligible Groq keys by operator priority, then least-recently-used.
 * The LRU tie-breaker yields round-robin behaviour for keys with equal priority.
 */
export function orderEligibleKeys<T extends KeyCandidate>(
  keys: T[],
  excludedIds: string[] = [],
  inFlightIds: ReadonlySet<string> = new Set<string>(),
): T[] {
  const excluded = new Set(excludedIds);
  return keys
    .filter((key) => key.enabled && key.provider === "groq" && !excluded.has(key.id) && !inFlightIds.has(key.id))
    .sort((a, b) => {
      const priority = a.priority - b.priority;
      if (priority !== 0) return priority;
      const aLast = a.lastUsedAt?.getTime() ?? 0;
      const bLast = b.lastUsedAt?.getTime() ?? 0;
      if (aLast !== bLast) return aLast - bLast;
      return a.id.localeCompare(b.id);
    });
}
