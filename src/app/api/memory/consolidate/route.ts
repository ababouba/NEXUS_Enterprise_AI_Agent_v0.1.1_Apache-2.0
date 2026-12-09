// SPDX-License-Identifier: Apache-2.0
import { recordAudit } from "@/lib/agent/audit";
import { bootstrap } from "@/lib/agent/config";
import { sleepTimeConsolidate } from "@/lib/agent/memory";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Sleep-time compute / auto-dream: background memory consolidation. */
export async function POST(req: Request) {
  setRequestContext(req, "memory-consolidate");
  await bootstrap();
  const result = await sleepTimeConsolidate();
  await recordAudit({
    actor: "sleep-time-compute",
    action: "memory_consolidation",
    category: "memory",
    input: "idle-window",
    output: `merged=${result.merged} summaries=${result.summaries} lessons=${result.lessons} expired=${result.expired} in ${result.ms}ms`,
    reasoning: "تجميع الذكريات في الخلفية: إزالة تكرار دلالي، إبطال الذكريات القديمة، بناء ملخص هرمي (RAPTOR) وإعادة كتابة الذاكرة الإجرائية (LangMem).",
    confidence: 0.9,
  });
  return guardJson({ ok: true, ...result });
}
