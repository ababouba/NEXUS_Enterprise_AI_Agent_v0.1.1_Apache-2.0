// SPDX-License-Identifier: Apache-2.0
import { exportAudit, listAudit, verifyChain } from "@/lib/agent/audit";
import { bootstrap } from "@/lib/agent/config";
import { guardJson, guardRaw, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  setRequestContext(req, "audit");
  await bootstrap();
  const url = new URL(req.url);
  const format = url.searchParams.get("format") ?? "json";
  const runId = url.searchParams.get("runId") ?? undefined;
  const category = url.searchParams.get("category") ?? undefined;
  const limit = Math.min(5000, Number(url.searchParams.get("limit") ?? 120));

  if (format === "csv") {
    const csv = await exportAudit("csv", runId);
    return guardRaw(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="nexus-audit-${Date.now()}.csv"`,
      },
    });
  }

  const rows = await listAudit({ runId, category, limit });
  const chain = await verifyChain();
  return guardJson({ audit: rows, chain });
}

export async function POST(req: Request) {
  setRequestContext(req, "audit");
  const chain = await verifyChain();
  return guardJson({ chain });
}
