// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { groqReasoningEffort } from "../src/lib/agent/model-params.ts";

test("keeps Qwen 3.8 default reasoning mode explicit", () => {
  assert.equal(groqReasoningEffort("qwen/qwen3.8-27b", "default"), "default");
});

test("omits unsupported default reasoning_effort for GPT-OSS", () => {
  assert.equal(groqReasoningEffort("openai/gpt-oss-120b", "default"), undefined);
  assert.equal(groqReasoningEffort("openai/gpt-oss-20b", "medium"), "medium");
});
