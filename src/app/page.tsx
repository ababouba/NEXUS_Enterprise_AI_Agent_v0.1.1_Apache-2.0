// SPDX-License-Identifier: Apache-2.0
import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { memories } from "@/db/schema";
import { bootstrap, getSettings, listKeys, stats } from "@/lib/agent/config";
import { MODEL_CATALOG } from "@/lib/agent/llm";
import { computeMetrics, buildMcpManifest } from "@/lib/agent/metrics";
import { coreBlocks, memoryStats } from "@/lib/agent/memory";
import { listRuns, listThreads } from "@/lib/agent/runner";
import { Console } from "@/components/Console";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  await db.execute(sql`select 1`);
  await bootstrap();

  const [settings, keys, store, runs, threads, metrics, manifest, mStats, core, memoryRows] = await Promise.all([
    getSettings(),
    listKeys(),
    stats(),
    listRuns(40),
    listThreads(50),
    computeMetrics(),
    Promise.resolve(buildMcpManifest("", "execute", 1)),
    memoryStats(),
    coreBlocks("operator"),
    db
      .select({
        id: memories.id,
        scope: memories.scope,
        kind: memories.kind,
        content: memories.content,
        confidence: memories.confidence,
        hits: memories.hits,
        source: memories.source,
        validAt: memories.validAt,
        invalidAt: memories.invalidAt,
        createdAt: memories.createdAt,
      })
      .from(memories)
      .orderBy(desc(memories.createdAt))
      .limit(120),
  ]);

  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : ("" as string));

  return (
    <Console
      initial={{
        runs: runs.map((r) => ({ ...r, createdAt: iso(r.createdAt) })),
        threads,
        settings: settings as unknown as import("@/components/types").SettingsDto,
        keys: keys.map((k) => ({ ...k, lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null })),
        models: MODEL_CATALOG.map((m) => ({ id: m.id, label: m.label, context: m.context, inputPrice: m.inputPrice, outputPrice: m.outputPrice, speed: m.speed })),
        mode: settings.simulation || keys.length === 0 ? "simulation" : "live",
        metrics: metrics as unknown as import("@/components/types").MetricsDto,
        tools: manifest as unknown as import("@/components/types").ToolsManifestDto,
        memories: memoryRows.map((m) => ({ ...m, validAt: iso(m.validAt), invalidAt: m.invalidAt ? m.invalidAt.toISOString() : null, createdAt: iso(m.createdAt) })),
        memoryStats: mStats as unknown as Array<{ scope: string; active: number; invalidated: number; hits: number }>,
        coreMemory: core,
        store,
      }}
    />
  );
}
