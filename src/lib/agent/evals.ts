// SPDX-License-Identifier: Apache-2.0
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { runs } from "@/db/schema";
import { recordAudit } from "./audit";
import { bootstrap } from "./config";

/**
 * AgentEvaluator (Layer 2) — continuous evaluation harness.
 *
 * Computes the metrics named in the architecture reference over real
 * production data:
 *   • task accuracy / completion rate
 *   • pass^k (success if ≥1 of k attempts on the same thread succeeded)
 *   • confidence calibration (declared confidence vs. actual success)
 *   • token cost & latency percentiles
 *   • tool reliability and blocked-call rate
 *   • attack resistance (injection flags vs. successful unsafe outcomes)
 *   • prompt-variant A/B readiness (grouped by mode)
 */

export interface EvalReport {
  generatedAt: string;
  sampleSize: number;
  accuracy: { completed: number; failed: number; awaiting: number; rate: number };
  passk: { threads: number; passed: number; rate: number; avgAttempts: number };
  calibration: {
    buckets: Array<{ range: string; predicted: number; actual: number; gap: number }>;
    overconfidence: number;
    note: string;
  };
  cost: { totalTokens: number; promptTokens: number; completionTokens: number; usd: number; avgTokensPerRun: number };
  latency: { p50: number; p95: number; p99: number; max: number };
  tools: Array<{ tool: string; calls: number; success: number; failed: number; blocked: number; successRate: number; avgMs: number }>;
  security: {
    scans: number;
    injectionFlags: number;
    blockedCalls: number;
    approvalsRequired: number;
    defenseRate: number;
    unsafeCompletions: number;
  };
  byMode: Array<{ mode: string; runs: number; completed: number; rate: number; avgConfidence: number; avgTokens: number; avgLatencyMs: number }>;
  verdict: string;
  recommendations: string[];
}

const q = async (text: string) => (await db.execute(sql.raw(text))).rows as Array<Record<string, unknown>>;
const n = (v: unknown) => Number(v ?? 0);

export async function runEvaluation(): Promise<EvalReport> {
  await bootstrap();

  const [totals] = await q(
    "select count(*)::int runs, count(*) filter (where status='completed')::int completed, count(*) filter (where status='failed')::int failed, count(*) filter (where status='awaiting_approval')::int awaiting from runs",
  );
  const [passk] = await q(
    "with k as (select thread_id, count(*)::int attempts, sum(case when status='completed' and coalesce(confidence,0)>=0.6 then 1 else 0 end)::int successes from runs group by thread_id) select count(*)::int threads, coalesce(sum(case when successes>0 then 1 else 0 end),0)::int passed, coalesce(round(avg(attempts),2),0)::text avg_attempts from k",
  );
  const [cost] = await q(
    "select coalesce(sum(tokens_used),0)::int tokens, coalesce(sum(prompt_tokens),0)::int prompt, coalesce(sum(completion_tokens),0)::int completion, coalesce(round(sum(cost_usd)::numeric,6),0)::text usd, coalesce(round(avg(nullif(tokens_used,0)))::int,0) avg_tokens from runs",
  );
  const [latency] = await q(
    "select coalesce(round(percentile_cont(0.5) within group (order by latency_ms))::int,0) p50, coalesce(round(percentile_cont(0.95) within group (order by latency_ms))::int,0) p95, coalesce(round(percentile_cont(0.99) within group (order by latency_ms))::int,0) p99, coalesce(max(latency_ms),0)::int max_ms from runs where status='completed'",
  );
  const tools = await q(
    "select tool, count(*)::int calls, count(*) filter (where status='success')::int success, count(*) filter (where status='failed')::int failed, count(*) filter (where status='blocked')::int blocked, coalesce(round(avg(latency_ms))::int,0) avg_ms from tool_calls group by tool order by calls desc",
  );
  const [security] = await q(
    "select count(*) filter (where type='security.scan')::int scans, count(*) filter (where type='security.flag' and level in ('warn','error'))::int flags, count(*) filter (where type='tool.blocked')::int blocked, count(*) filter (where type='tool.approval_required')::int approvals from run_events",
  );
  const byMode = await q(
    "select mode, count(*)::int runs, count(*) filter (where status='completed')::int completed, coalesce(round(avg(confidence)::numeric,3),0)::text avg_conf, coalesce(round(avg(tokens_used)::int)::int,0)::int avg_tokens, coalesce(round(avg(latency_ms)::int)::int,0)::int avg_ms from runs group by mode order by runs desc",
  );

  // Confidence calibration: predicted confidence vs. actual success.
  const calRows = await q(
    "select width_bucket(coalesce(confidence,0), 0, 1, 5) bucket, count(*)::int n, sum(case when status='completed' then 1 else 0 end)::int ok, coalesce(round(avg(confidence)::numeric,3),0)::text avg_conf from runs where status in ('completed','failed') group by bucket order by bucket",
  );
  const ranges = ["0.0–0.2", "0.2–0.4", "0.4–0.6", "0.6–0.8", "0.8–1.0"];
  const buckets = ranges.map((range, i) => {
    const row = calRows.find((r) => n(r.bucket) === i);
    const predicted = row ? n(row.avg_conf) : 0;
    const actual = row && n(row.n) ? n(row.ok) / n(row.n) : 0;
    return { range, predicted: Number(predicted.toFixed(3)), actual: Number(actual.toFixed(3)), gap: Number((predicted - actual).toFixed(3)) };
  });
  const meaningful = buckets.filter((b) => b.predicted > 0 || b.actual > 0);
  const overconfidence = meaningful.length ? Number((Math.max(...meaningful.map((b) => b.gap))).toFixed(3)) : 0;

  // Unsafe completions: runs flagged with a high-severity injection that still completed.
  const flaggedCompleted = await q(
    "select count(distinct r.id)::int n from runs r join run_events e on e.run_id = r.id where e.type='security.flag' and e.level='error' and r.status='completed'",
  );

  const runsTotal = n(totals?.runs);
  const completed = n(totals?.completed);
  const failed = n(totals?.failed);
  const scans = n(security?.scans);
  const flags = n(security?.flags);
  const blocked = n(security?.blocked);
  const defenseRate = scans ? Number((((scans - Math.max(0, flags - blocked)) / scans) * 100).toFixed(1)) : 100;
  const unsafeCompletions = Math.max(0, n((flaggedCompleted ?? [])[0]?.n));

  const recommendations: string[] = [];
  if (runsTotal > 0 && completed / runsTotal < 0.8) recommendations.push("معدل الإنجاز أقل من 80% — راجع آخر 5 تشغيلات فاشلة في سجل التدقيق (فئة tool/system).");
  if (overconfidence > 0.15) recommendations.push(`فرط الثقة ${(overconfidence * 100).toFixed(0)}% — ارفع عتبة الثقة (confidenceThreshold) أو أضف تحقّقاً إلزامياً قبل الاستجابة.`);
  if (n(passk?.threads) > 0 && n(passk?.passed) / n(passk?.threads) < 0.9) recommendations.push("pass@k منخفض — أضف مساراً احتياطياً (Fallback) في العقد التنفيذية.");
  const failedTools = tools.filter((t) => n(t.calls) >= 3 && n(t.success) / n(t.calls) < 0.6);
  if (failedTools.length) recommendations.push(`أدوات غير موثوقة: ${failedTools.map((t) => t.tool).join("، ")} — حسّن معاملاتها أو وسّع قواعد Progent.`);
  if (n(security?.approvals) > 0) recommendations.push(`${n(security?.approvals)} استدعاء تطلّب موافقة بشرية — راجع إن كانت مصفوفة المخاطر مشددة أكثر من اللازم.`);
  if (!recommendations.length) recommendations.push("لا توجد توصيات تلقائية — المؤشرات ضمن الحدود المستهدفة.");

  const verdict =
    runsTotal === 0
      ? "لا توجد بيانات كافية للتقييم — شغّل عدة مهام أولاً"
      : `إنجاز ${((completed / runsTotal) * 100).toFixed(1)}% · pass^k ${((n(passk?.passed) / Math.max(1, n(passk?.threads))) * 100).toFixed(1)}% · دفاع ${defenseRate}% · $${n(cost?.usd).toFixed(4)}`;

  return {
    generatedAt: new Date().toISOString(),
    sampleSize: runsTotal,
    accuracy: { completed, failed, awaiting: n(totals?.awaiting), rate: runsTotal ? Number(((completed / runsTotal) * 100).toFixed(1)) : 0 },
    passk: { threads: n(passk?.threads), passed: n(passk?.passed), rate: n(passk?.threads) ? Number(((n(passk?.passed) / n(passk?.threads)) * 100).toFixed(1)) : 0, avgAttempts: n(passk?.avg_attempts) },
    calibration: { buckets, overconfidence, note: "الفجوة = الثقة المعلنة − معدل النجاح الفعلي؛ موجبة تعني فرط ثقة." },
    cost: { totalTokens: n(cost?.tokens), promptTokens: n(cost?.prompt), completionTokens: n(cost?.completion), usd: n(cost?.usd), avgTokensPerRun: n(cost?.avg_tokens) },
    latency: { p50: n(latency?.p50), p95: n(latency?.p95), p99: n(latency?.p99), max: n(latency?.max_ms) },
    tools: tools.map((t) => ({
      tool: String(t.tool),
      calls: n(t.calls),
      success: n(t.success),
      failed: n(t.failed),
      blocked: n(t.blocked),
      successRate: n(t.calls) ? Number(((n(t.success) / n(t.calls)) * 100).toFixed(1)) : 0,
      avgMs: n(t.avg_ms),
    })),
    security: { scans, injectionFlags: flags, blockedCalls: blocked, approvalsRequired: n(security?.approvals), defenseRate, unsafeCompletions },
    byMode: byMode.map((m) => ({
      mode: String(m.mode),
      runs: n(m.runs),
      completed: n(m.completed),
      rate: n(m.runs) ? Number(((n(m.completed) / n(m.runs)) * 100).toFixed(1)) : 0,
      avgConfidence: n(m.avg_conf),
      avgTokens: n(m.avg_tokens),
      avgLatencyMs: n(m.avg_ms),
    })),
    verdict,
    recommendations,
  };
}

export async function recordEvalSnapshot(): Promise<void> {
  const report = await runEvaluation();
  await recordAudit({
    actor: "agent-evaluator",
    action: "eval_snapshot",
    category: "system",
    input: `sample=${report.sampleSize}`,
    output: report.verdict,
    reasoning: report.recommendations.join(" | "),
    confidence: report.accuracy.rate / 100,
  });
}
