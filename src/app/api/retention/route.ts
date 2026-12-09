// SPDX-License-Identifier: Apache-2.0
import { applyRetention } from "@/lib/agent/retention";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/retention?days=30 — prune heavy blobs and expired memories while
 * keeping the compliance window of the append-only audit trail intact.
 */
export async function POST(req: Request) {
  setRequestContext(req, "retention");
  const url = new URL(req.url);
  const days = Number(url.searchParams.get("days") ?? 30);
  const keepAuditDays = Number(url.searchParams.get("keepAuditDays") ?? 365);
  const result = await applyRetention({ days, keepAuditDays });
  return guardJson({ ok: true, ...result });
}
