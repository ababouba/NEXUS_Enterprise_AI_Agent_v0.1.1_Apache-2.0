// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { orderEligibleKeys } from "../src/lib/agent/keypool.ts";

const date = (value) => new Date(value);
const keys = [
  { id: "a", provider: "groq", enabled: true, priority: 10, lastUsedAt: null },
  { id: "b", provider: "groq", enabled: true, priority: 10, lastUsedAt: null },
  { id: "c", provider: "groq", enabled: true, priority: 10, lastUsedAt: date("2026-12-01T00:00:00Z") },
  { id: "d", provider: "groq", enabled: false, priority: 1, lastUsedAt: null },
  { id: "e", provider: "openai-compatible", enabled: true, priority: 1, lastUsedAt: null },
];

test("returns only enabled Groq keys", () => {
  assert.deepEqual(orderEligibleKeys(keys).map((key) => key.id), ["a", "b", "c"]);
});

test("uses priority first and least-recently-used within a priority", () => {
  const rows = [
    { ...keys[0], priority: 20, lastUsedAt: date("2026-12-02T00:00:00Z") },
    { ...keys[1], priority: 10, lastUsedAt: date("2026-12-03T00:00:00Z") },
    { ...keys[2], priority: 10, lastUsedAt: date("2026-12-01T00:00:00Z") },
  ];
  assert.deepEqual(orderEligibleKeys(rows).map((key) => key.id), ["c", "b", "a"]);
});

test("skips keys already leased or excluded for a request", () => {
  assert.deepEqual(orderEligibleKeys(keys, ["a"], new Set(["b"])).map((key) => key.id), ["c"]);
});
