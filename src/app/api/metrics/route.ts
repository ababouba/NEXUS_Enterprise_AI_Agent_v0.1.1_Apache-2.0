// SPDX-License-Identifier: Apache-2.0
import { computeMetrics } from "@/lib/agent/metrics";
import * as semanticCache from "@/lib/agent/semanticcache";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Layer 2 — AgentEvaluator operational KPI snapshot. */
export async function GET(req: Request) {
  setRequestContext(req, "metrics");
  const base = await computeMetrics();
  return guardJson({ ...base, responseCache: semanticCache.stats() });
}
