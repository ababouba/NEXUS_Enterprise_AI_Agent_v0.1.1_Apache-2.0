// SPDX-License-Identifier: Apache-2.0
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agentApiKeys } from "@/db/schema";
import { addKey, bootstrap, listKeys, removeKey, setKeyState } from "@/lib/agent/config";
import { recordAudit } from "@/lib/agent/audit";
import { maskKey } from "@/lib/agent/llm";
import { decryptSecret } from "@/lib/agent/secrets";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  setRequestContext(req, "keys");
  await bootstrap();
  return guardJson({ keys: await listKeys() });
}

export async function POST(req: Request) {
  setRequestContext(req, "keys");
  await bootstrap();
  const body = (await req.json()) as { label?: string; keyValue?: string; provider?: string; priority?: number };
  if (!body.keyValue?.trim()) return guardJson({ error: "حقل keyValue مطلوب" }, { status: 400 });
  try {
    const id = await addKey({
      label: body.label ?? `groq-${Date.now().toString(36)}`,
      keyValue: body.keyValue,
      provider: "groq",
      priority: body.priority ?? 100,
    });
    await recordAudit({
      actor: "human:operator",
      action: "add_api_key",
      category: "governance",
      input: maskKey(body.keyValue),
      output: `id=${id}`,
      reasoning: "إضافة مفتاح إلى مجمع المفاتيح مع جدولة round-robin ومفتاح دائرة مستقل لكل مفتاح",
      confidence: 1,
      userConsent: "granted",
    });
    return guardJson({ ok: true, id, keys: await listKeys() }, { status: 201 });
  } catch (err) {
    return guardJson({ error: String(err) }, { status: 400 });
  }
}

export async function PATCH(req: Request) {
  setRequestContext(req, "keys");
  const body = (await req.json()) as { id?: string; enabled?: boolean; breakerState?: string; priority?: number };
  if (!body.id) return guardJson({ error: "حقل id مطلوب" }, { status: 400 });
  await setKeyState(body.id, { enabled: body.enabled, breakerState: body.breakerState, priority: body.priority });
  return guardJson({ ok: true, keys: await listKeys() });
}

export async function DELETE(req: Request) {
  setRequestContext(req, "keys");
  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  if (!id) return guardJson({ error: "معرّف المفتاح مطلوب" }, { status: 400 });
  const [row] = await db.select({ label: agentApiKeys.label, keyValue: agentApiKeys.keyValue }).from(agentApiKeys).where(eq(agentApiKeys.id, id)).limit(1);
  await removeKey(id);
  await recordAudit({
    actor: "human:operator",
    action: "remove_api_key",
    category: "governance",
    input: row ? `${row.label} ${maskKey(decryptSecret(row.keyValue))}` : id,
    output: "removed",
    reasoning: "إزالة مفتاح من المجمع (تدوير المفاتيح / إبطال اعتماد)",
    confidence: 1,
    userConsent: "granted",
  });
  return guardJson({ ok: true, keys: await listKeys() });
}
