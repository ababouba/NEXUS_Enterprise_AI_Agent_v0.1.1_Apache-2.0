// SPDX-License-Identifier: Apache-2.0
import { diagnose, testGroqKey } from "@/lib/agent/diagnostics";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/diagnose          → environment + database + network diagnosis
 * GET /api/diagnose?live=1   → also performs a REAL Groq completion call
 */
export async function GET(req: Request) {
  setRequestContext(req, "diagnose");
  const url = new URL(req.url);
  const live = url.searchParams.get("live") === "1";
  const model = url.searchParams.get("model") ?? undefined;
  return guardJson(await diagnose({ live, model }));
}

/** POST /api/diagnose → same as ?live=1 with an optional ad-hoc key/model. */
export async function POST(req: Request) {
  setRequestContext(req, "diagnose");
  const body = (await req.json().catch(() => ({}))) as { keyValue?: string; keyId?: string; model?: string; prompt?: string; full?: boolean };
  if (body.full) {
    const result = await diagnose({ live: true, model: body.model });
    return guardJson({ ...result, probe: await testGroqKey(body) });
  }
  return guardJson(await testGroqKey(body));
}
