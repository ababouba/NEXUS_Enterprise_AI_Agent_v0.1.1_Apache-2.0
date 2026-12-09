// SPDX-License-Identifier: Apache-2.0
import type { AgentEvent, NexusState, SettingsRow } from "./types";

/**
 * Section 6 — StateGraph execution engine (TypeScript port of the LangGraph
 * model): typed state, node functions, conditional edges, checkpointing after
 * every super-step, interrupts with resumable state and git-like branching.
 */

export const END = "__end__";

export type EmitFn = (
  type: AgentEvent["type"],
  init: { title: string; detail?: string; level?: AgentEvent["level"]; payload?: Record<string, unknown> | null },
) => AgentEvent;

export interface NodeContext {
  state: NexusState;
  settings: SettingsRow;
  emit: EmitFn;
  /** persist a checkpoint (durability="sync") — provided by the runner */
  checkpoint: (node: string) => Promise<void>;
  /** LLM accounting hook */
  account: (usage: { prompt: number; completion: number }, model: string, costUsd: number, latencyMs: number) => void;
  signal: AbortSignal;
}

export type NodeResult = { goto?: string; halt?: boolean } | void;
export type NodeFn = (ctx: NodeContext) => Promise<NodeResult | void>;
export type EdgeResolver = string | ((state: NexusState) => string);

export interface GraphDef {
  entry: string;
  nodes: Record<string, NodeFn>;
  edges: Record<string, EdgeResolver>;
}

export interface InvokeOptions {
  startNode?: string;
  maxNodes?: number;
  onNode?: (node: string, state: NexusState) => void | Promise<void>;
}

export interface InvokeResult {
  state: NexusState;
  visited: string[];
  halted: boolean;
  interrupted: boolean;
}

export class StateGraph {
  constructor(public readonly def: GraphDef) {}

  private resolve(next: EdgeResolver | undefined, state: NexusState): string {
    if (!next) return END;
    return typeof next === "function" ? next(state) : next;
  }

  async invoke(ctx: Omit<NodeContext, "state">, state: NexusState, opts: InvokeOptions = {}): Promise<InvokeResult> {
    let current = opts.startNode ?? this.def.entry;
    const visited: string[] = [];
    const maxNodes = opts.maxNodes ?? 64;
    let halted = false;

    while (current !== END && visited.length < maxNodes) {
      const node = this.def.nodes[current];
      if (!node) throw new Error(`عقدة غير معرّفة في الرسم البياني: ${current}`);
      visited.push(current);
      if (opts.onNode) await opts.onNode(current, state);

      const started = Date.now();
      ctx.emit("node.enter", { title: `العقدة: ${current}`, level: "info", payload: { node: current, step: state.steps } });
      const nodeCtx: NodeContext = { ...ctx, state };
      const result = await node(nodeCtx);
      const ms = Date.now() - started;

      await ctx.checkpoint(current);
      ctx.emit("node.exit", {
        title: `اكتملت العقدة: ${current} (${ms}ms)`,
        level: "success",
        payload: { node: current, ms, tokens: state.tokens.total, goto: result?.goto ?? null },
      });
      state.nodeTrace.push({ node: current, at: started, ms, tokens: state.tokens.total });

      if (state.status === "awaiting_approval" || result?.halt) {
        halted = true;
        break;
      }
      current = result?.goto ?? this.resolve(this.def.edges[current], state);
    }

    return {
      state,
      visited,
      halted,
      interrupted: state.status === "awaiting_approval",
    };
  }
}
