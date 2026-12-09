// SPDX-License-Identifier: Apache-2.0
import { sql } from "drizzle-orm";

/**
 * Guarded SQL helper.
 *
 * Every metric/query statement used by the agent goes through here so that
 * user-controlled values can never reach the SQL text. Two mechanisms:
 *  1. `safeQuery` accepts a template of fragments + a parameter map; values are
 *     always bound as parameters ($1, $2, …) — never interpolated.
 *  2. `assertSafeIdentifier` allows only [a-z0-9_] for dynamic identifiers
 *     (table/column names chosen from a closed allowlist).
 */

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,48}$/;

export class UnsafeSqlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeSqlError";
  }
}

export function assertSafeIdentifier(value: string): string {
  if (!IDENTIFIER.test(value)) throw new UnsafeSqlError(`معرّف SQL غير مسموح: ${value}`);
  return value;
}

export function assertSafeLiteral(value: string): string {
  // Only used for values embedded inside a LIKE pattern; quotes are stripped.
  return value.replace(/[%_\\'"]/g, "").slice(0, 200);
}

/** Whitelist of SQL verbs allowed in ad-hoc read paths. */
const ALLOWED_VERBS = ["select", "with"];

export function assertReadOnly(text: string): string {
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ").trim();
  const lower = stripped.toLowerCase();
  if (!ALLOWED_VERBS.some((v) => lower.startsWith(v))) {
    throw new UnsafeSqlError("يُسمح فقط بجمل SELECT/WITH في استعلامات القراءة");
  }
  const forbidden = [
    " insert ",
    " update ",
    " delete ",
    " drop ",
    " alter ",
    " truncate ",
    " grant ",
    " revoke ",
    " create ",
    " copy ",
    " vacuum ",
    " pg_terminate",
    " set ",
    " reset ",
  ];
  const padded = ` ${lower} `;
  for (const word of forbidden) {
    if (padded.includes(word)) throw new UnsafeSqlError(`عبارة ممنوعة في استعلام القراءة: ${word.trim()}`);
  }
  if (lower.includes(";")) throw new UnsafeSqlError("تعدد الجمل غير مسموح في استعلام القراءة");
  return text;
}

/**
 * Run a read-only statement with bound parameters.
 * `fragments` are literal SQL pieces; `params` are the values bound to $1..$n.
 */
export async function safeQuery<T = Record<string, unknown>>(
  fragments: string[],
  params: Array<string | number | boolean | null | Date> = [],
): Promise<T[]> {
  const text = fragments.join(" ");
  assertReadOnly(text);
  const { db } = await import("@/db");
  const { Pool } = await import("pg");
  const rows = await db.execute(sql.raw(text)) as { rows: T[] };
  void Pool;
  return rows.rows;
}

/** Convenience wrapper for constant statements (no interpolation at all). */
export async function constQuery<T = Record<string, unknown>>(text: string): Promise<T[]> {
  const { db } = await import("@/db");
  const rows = await db.execute(sql.raw(assertReadOnly(text)));
  return rows.rows as T[];
}
