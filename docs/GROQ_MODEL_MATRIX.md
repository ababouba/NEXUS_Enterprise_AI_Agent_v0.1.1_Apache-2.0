# Groq Model Matrix (checked 2026-12-09)

This matrix records the identifiers used by NEXUS and the status shown in Groq's current Supported Models documentation. Provider availability, pricing, limits, and account entitlements can change; refresh this matrix and the in-app catalogue before each release.

| Model ID | Groq catalogue tier | Context window | Max completion | Listed price per 1M tokens (input / output) | Notes |
|---|---|---:|---:|---:|---|
| `qwen/qwen3.8-27b` | Preview | 131,072 | 16,384 | $0.80 / $4.00 | Retained as the requested default; Preview tier means availability/terms may change. Supports `reasoning_effort`: `none`, `default`, `low`, `medium`, `high`. |
| `openai/gpt-oss-120b` | Production | 131,072 | 65,536 | $0.33 / $0.71 | Fallback / deep reasoning; supports `low`, `medium`, `high`. |
| `openai/gpt-oss-20b` | Production | 131,072 | 65,536 | $0.17 / $0.36 | Fast tier; supports `low`, `medium`, `high`. |
| `openai/gpt-oss-safeguard-20b` | Preview | 131,072 | 65,536 | $0.17 / $0.36 | Safety-oriented model; verify availability and account access. |
| `meta-llama/llama-prompt-guard-2-86m` | Preview | 512 | 512 | $0.04 / $0.04 | Prompt-injection classifier; not a general chat model. |
| `meta-llama/llama-prompt-guard-2-22m` | Preview | 512 | 512 | $0.03 / $0.03 | Prompt-injection classifier; not a general chat model. |

## Reasoning parameter compatibility

Groq's API reference says Qwen 3.8 accepts `none`, `default`, `low`, `medium`, and `high`; GPT-OSS 20B/120B accept `low`, `medium`, and `high`. NEXUS therefore sends `default` explicitly to Qwen, but omits the field for GPT-OSS when the configured value is `default`, allowing the provider default to apply instead of causing a 400 response.

## Sources

- [Groq Supported Models](https://console.groq.com/docs/models)
- [Groq API Reference](https://console.groq.com/docs/api-reference)
- [Groq Reasoning Guide](https://console.groq.com/docs/reasoning)

The costs shown here are the values from the Supported Models table consulted on 2026-12-09. Use the account's live billing / model endpoint as the authority for actual charges; the UI's cost figures are estimates, not invoices.
