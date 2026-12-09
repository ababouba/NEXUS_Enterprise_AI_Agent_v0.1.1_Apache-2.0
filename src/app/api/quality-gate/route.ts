// SPDX-License-Identifier: Apache-2.0
import { qualityGate } from "@/lib/agent/smoke";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/quality-gate → the continuous quality gate.
 * Returns 503 when a critical check fails, so it can be wired into a
 * deployment pipeline as a blocking step.
 */
export async function GET(req: Request) {
  setRequestContext(req, "gate");
  const report = await qualityGate();
  return guardJson(report, { status: report.passed ? 200 : 503 });
}
