// SPDX-License-Identifier: Apache-2.0
import type { AgentEvent, AgentEventType } from "./types";

/**
 * In-process event bus — the TypeScript equivalent of LangGraph's
 * astream_events (Section 6.6). Persisted events are replayed from Postgres
 * first, then live events are pushed to subscribers (SSE).
 */

type Listener = (event: AgentEvent) => void;

interface Channel {
  listeners: Set<Listener>;
  buffer: AgentEvent[];
  seq: number;
  closed: boolean;
}

const channels = new Map<string, Channel>();
const BUFFER_CAP = 800;

function channel(runId: string): Channel {
  let ch = channels.get(runId);
  if (!ch) {
    ch = { listeners: new Set(), buffer: [], seq: 0, closed: false };
    channels.set(runId, ch);
  }
  return ch;
}

export function publish(
  runId: string,
  type: AgentEventType,
  init: { title: string; detail?: string; node?: string; level?: AgentEvent["level"]; payload?: Record<string, unknown> | null },
): AgentEvent {
  const ch = channel(runId);
  ch.seq += 1;
  const event: AgentEvent = {
    runId,
    seq: ch.seq,
    type,
    node: init.node,
    level: init.level ?? "info",
    title: init.title,
    detail: init.detail,
    payload: init.payload ?? null,
    ts: Date.now(),
  };
  ch.buffer.push(event);
  if (ch.buffer.length > BUFFER_CAP) ch.buffer.splice(0, ch.buffer.length - BUFFER_CAP);
  for (const listener of ch.listeners) {
    try {
      listener(event);
    } catch {
      /* listener errors must not break the run */
    }
  }
  return event;
}

export function seedSeq(runId: string, seq: number): void {
  const ch = channel(runId);
  if (seq > ch.seq) ch.seq = seq;
}

export function subscribe(runId: string, listener: Listener): () => void {
  const ch = channel(runId);
  ch.listeners.add(listener);
  return () => {
    ch.listeners.delete(listener);
  };
}

export function closeChannel(runId: string): void {
  const ch = channels.get(runId);
  if (!ch) return;
  ch.closed = true;
  for (const listener of ch.listeners) {
    try {
      listener({ runId, seq: -1, type: "run.completed", level: "info", title: "__close__", ts: Date.now() });
    } catch {
      /* noop */
    }
  }
  ch.listeners.clear();
  setTimeout(() => {
    const existing = channels.get(runId);
    if (existing && existing.listeners.size === 0) channels.delete(runId);
  }, 60_000);
}

export function isClosed(runId: string): boolean {
  return channels.get(runId)?.closed ?? false;
}

export function activeRuns(): string[] {
  return Array.from(channels.entries())
    .filter(([, ch]) => !ch.closed)
    .map(([id]) => id);
}
