// SPDX-License-Identifier: Apache-2.0
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { bootstrap, getSettings, listKeys, stats } from "@/lib/agent/config";
import { guardJson, setRequestContext } from "@/lib/api/guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  setRequestContext(req, "health");
  try {
    await db.execute(sql`select 1`);
    const boot = await bootstrap();
    const settings = await getSettings();
    const keys = await listKeys();
    const store = await stats();
    const live = keys.filter((k) => k.breakerState !== "OPEN").length;
    return guardJson({
      ok: true,
      database: "up",
      agent: {
        version: "3.0.0",
        bootstrap: boot,
        mode: settings.simulation || keys.length === 0 ? "simulation" : "live",
        models: {
          primary: settings.primaryModel,
          fallback: settings.fallbackModel,
          fast: settings.fastModel,
          reasoning: settings.reasoningModel,
          guard: settings.guardModel,
        },
        keys: { total: keys.length, available: live, open: keys.filter((k) => k.breakerState === "OPEN").length },
        knowledge: store,
      },
    });
  } catch (err) {
    return guardJson({ ok: false, error: String(err) }, { status: 500 });
  }
}
