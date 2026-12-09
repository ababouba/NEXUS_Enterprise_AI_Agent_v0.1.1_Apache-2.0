// SPDX-License-Identifier: Apache-2.0
import { AsyncLocalStorage } from "node:async_hooks";
import { NextResponse } from "next/server";

/**
 * API response decoration:
 *  - in-process token-bucket metadata (informational; not a request blocker)
 *  - standard response security headers
 *  - request-id propagation for audit correlation
 *
 * This helper is not authentication, authorization, or an upstream rate-limit
 * boundary. Public deployments must enforce those controls before the route.
 */

interface Bucket {
  tokens: number;
  updatedAt: number;
}

const buckets = new Map<string, Bucket>();
const LIMIT = 120; // requests
const WINDOW_MS = 60_000;

export function rateLimit(key: string, limit = LIMIT, windowMs = WINDOW_MS): { allowed: boolean; remaining: number; retryAfterMs: number } {
  const now = Date.now();
  const bucket = buckets.get(key) ?? { tokens: limit, updatedAt: now };
  const elapsed = now - bucket.updatedAt;
  if (elapsed >= windowMs) {
    bucket.tokens = limit;
    bucket.updatedAt = now;
  } else {
    bucket.tokens = Math.min(limit, bucket.tokens + (elapsed / windowMs) * limit);
    bucket.updatedAt = now;
  }
  if (bucket.tokens < 1) {
    buckets.set(key, bucket);
    return { allowed: false, remaining: 0, retryAfterMs: Math.ceil(windowMs - (now - bucket.updatedAt)) };
  }
  bucket.tokens -= 1;
  buckets.set(key, bucket);
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (now - v.updatedAt > windowMs * 5) buckets.delete(k);
    }
  }
  return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterMs: 0 };
}

export function clientKey(req: Request, scope = "api"): string {
  const headers = req.headers;
  const ip =
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    headers.get("x-real-ip") ||
    headers.get("cf-connecting-ip") ||
    "local";
  const agent = headers.get("user-agent")?.slice(0, 40) ?? "";
  return `${scope}:${ip}:${agent}`;
}

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export function withApiGuard(req: Request, res: NextResponse, scope = "api"): NextResponse {
  const rl = rateLimit(clientKey(req, scope));
  res.headers.set("X-RateLimit-Limit", String(LIMIT));
  res.headers.set("X-RateLimit-Remaining", String(rl.remaining));
  if (!rl.allowed) {
    res.headers.set("Retry-After", String(Math.ceil(rl.retryAfterMs / 1000)));
  }
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  res.headers.set("X-Request-Id", crypto.randomUUID());
  return res;
}

export function guardError(reason: string, status = 429): NextResponse {
  return NextResponse.json({ error: reason, rateLimited: status === 429 }, { status });
}

/** JSON response with rate-limit + security headers applied. */
export function guardJson(body: unknown, init?: ResponseInit & { scope?: string }): NextResponse {
  const { scope = "api", ...rest } = init ?? {};
  const res = NextResponse.json(body as never, rest);
  const req = currentRequest();
  return withApiGuard(req, res, scope);
}

/** Raw (non-JSON) response with the same protections — used for CSV exports. */
export function guardRaw(body: BodyInit | null, init?: ResponseInit & { scope?: string }): NextResponse {
  const { scope = "api", ...rest } = init ?? {};
  const res = new NextResponse(body, rest);
  return withApiGuard(currentRequest(), res, scope);
}

/**
 * Per-request context lets response helpers retain the correct request metadata
 * across concurrent async route handlers.
 */
const requestContext = new AsyncLocalStorage<{ req: Request; scope: string }>();

export function setRequestContext(req: Request, scope: string): void {
  requestContext.enterWith({ req, scope });
}

function currentRequest(): Request {
  return requestContext.getStore()?.req ?? new Request("http://localhost");
}

export function guardScopeOf(): string {
  return requestContext.getStore()?.scope ?? "api";
}

/** Convenience: wrap a handler so the request context is installed first. */
export function guarded<Args extends unknown[]>(
  scope: string,
  handler: (req: Request, ...args: Args) => Promise<Response> | Response,
): (req: Request, ...args: Args) => Promise<Response> {
  return async (req: Request, ...args: Args) =>
    requestContext.run({ req, scope }, async () => await handler(req, ...args));
}
