// SPDX-License-Identifier: Apache-2.0
import { bootstrap } from "@/lib/agent/config";
import { buildMcpManifest } from "@/lib/agent/metrics";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** MCP-inspired internal tool manifest; this route is not a wire-compatible MCP server. */
export async function GET(req: Request) {
  setRequestContext(req, "tools");
  await bootstrap();
  const url = new URL(req.url);
  const stage = (url.searchParams.get("stage") ?? "execute") as "analyze" | "plan" | "execute" | "deep";
  const steps = Number(url.searchParams.get("steps") ?? 1);
  return guardJson(buildMcpManifest(url.origin, stage, steps));
}
