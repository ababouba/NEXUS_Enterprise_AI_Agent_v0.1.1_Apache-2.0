// SPDX-License-Identifier: Apache-2.0

/**
 * Normalize reasoning_effort to the subset accepted by each Groq model family.
 * Groq accepts `default` for Qwen 3.8, but GPT-OSS only accepts low/medium/high;
 * omitting the field lets GPT-OSS use its provider default (medium).
 */
export function groqReasoningEffort(model: string, requested?: string | null): string | undefined {
  if (!requested) return undefined;
  if (model === "qwen/qwen3.8-27b") {
    return ["none", "default", "low", "medium", "high"].includes(requested) ? requested : undefined;
  }
  if (model.startsWith("openai/gpt-oss-")) {
    return ["low", "medium", "high"].includes(requested) ? requested : undefined;
  }
  return undefined;
}
