// SPDX-License-Identifier: Apache-2.0
import { testGroqKey } from "@/lib/agent/diagnostics";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/keys/test — real Groq call to validate a key/model pair.
 * Body: { keyValue? , keyId?, model?, prompt? }. The raw key is never logged;
 * only its masked form reaches the audit trail.
 */
export async function POST(req: Request) {
  setRequestContext(req, "keytest");
  try {
    const body = (await req.json()) as { keyValue?: string; keyId?: string; model?: string; prompt?: string };
    return guardJson(await testGroqKey(body));
  } catch (err) {
    return guardJson({ ok: false, status: 0, error: String(err), verdict: "فشل غير متوقع في مسبار الاتصال" }, { status: 500 });
  }
}
