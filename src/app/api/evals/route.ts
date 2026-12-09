// SPDX-License-Identifier: Apache-2.0
import { runEvaluation, recordEvalSnapshot } from "@/lib/agent/evals";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET  /api/evals → AgentEvaluator report over real production data
 * POST /api/evals → same + records an audited snapshot in the hash chain
 */
export async function GET(req: Request) {
  setRequestContext(req, "evals");
  return guardJson(await runEvaluation());
}

export async function POST(req: Request) {
  setRequestContext(req, "evals");
  const report = await runEvaluation();
  await recordEvalSnapshot();
  return guardJson({ ok: true, report });
}
