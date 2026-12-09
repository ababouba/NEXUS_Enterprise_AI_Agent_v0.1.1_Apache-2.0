// SPDX-License-Identifier: Apache-2.0
/**
 * Tiny in-process TTL cache with single-flight semantics.
 *
 * Used for expensive read paths (metrics aggregation, tool manifests, model
 * catalogs) that are polled by the dashboard every few seconds. Stale-while-
 * revalidate is intentionally avoided: entries expire and are recomputed, but
 * concurrent callers share a single in-flight computation.
 */

interface Entry<T> {
  value: T;
  expiresAt: number;
  inflight?: Promise<T>;
}

const store = new Map<string, Entry<unknown>>();

export async function cached<T>(key: string, ttlMs: number, compute: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const entry = store.get(key) as Entry<T> | undefined;

  if (entry && entry.expiresAt > now) return entry.value;
  if (entry?.inflight) return entry.inflight;

  const inflight = compute()
    .then((value) => {
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    })
    .catch((err) => {
      store.delete(key);
      throw err;
    });

  store.set(key, { ...(entry ?? { value: undefined as unknown as T, expiresAt: 0 }), inflight });
  return inflight;
}

export function invalidate(prefix?: string): void {
  if (!prefix) {
    store.clear();
    return;
  }
  for (const key of Array.from(store.keys())) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

export function cacheStats(): { entries: number; keys: string[] } {
  return { entries: store.size, keys: Array.from(store.keys()) };
}
