// SPDX-License-Identifier: Apache-2.0
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const globalForDb = globalThis as typeof globalThis & {
  __nexusNextJsPostgresqlPool?: Pool;
};

export const pool =
  globalForDb.__nexusNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    min: 0,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    maxUses: 7_500,
    keepAlive: true,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__nexusNextJsPostgresqlPool = pool;
}

export const db = drizzle(pool);
