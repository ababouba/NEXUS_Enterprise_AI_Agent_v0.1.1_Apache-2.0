// SPDX-License-Identifier: Apache-2.0
import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { hasEncryptionKey } from "./src/lib/agent/secrets";

const SAMPLE_PASSWORD = "replace-with-a-long-unique-password";

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cache-Control": "private, no-store",
};

function constantTimeEquals(expected: string, actual: string): boolean {
  const expectedBytes = Buffer.from(expected, "utf8");
  const actualBytes = Buffer.from(actual, "utf8");
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

function isAuthorized(header: string | null, expectedUser: string, expectedPassword: string): boolean {
  if (!header) return false;
  const match = /^Basic\s+(.+)$/i.exec(header);
  if (!match) return false;

  let decoded: string;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return false;
  }

  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const user = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  const validUser = constantTimeEquals(expectedUser, user);
  const validPassword = constantTimeEquals(expectedPassword, password);
  return validUser && validPassword;
}

function unavailable(): NextResponse {
  return new NextResponse("NEXUS production security is not configured. Set APP_AUTH_USER, APP_AUTH_PASSWORD, and NEXUS_ENCRYPTION_KEY.", {
    status: 503,
    headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" },
  });
}

export function proxy(request: NextRequest): NextResponse {
  const username = process.env.APP_AUTH_USER?.trim() ?? "";
  const password = process.env.APP_AUTH_PASSWORD ?? "";
  const hasPartialCredentials = Boolean(username) !== Boolean(password);
  const authConfigured = Boolean(username && password);
  let encryptionConfigured = false;
  try {
    encryptionConfigured = hasEncryptionKey();
  } catch {
    encryptionConfigured = false;
  }
  const unsafeProductionPassword =
    process.env.NODE_ENV === "production" && (password === SAMPLE_PASSWORD || password.length < 20);

  // Fail closed in production; do not expose operator endpoints accidentally.
  if (
    hasPartialCredentials ||
    unsafeProductionPassword ||
    (process.env.NODE_ENV === "production" && (!authConfigured || !encryptionConfigured))
  ) {
    return unavailable();
  }

  if (authConfigured && !isAuthorized(request.headers.get("authorization"), username, password)) {
    return new NextResponse("Authentication required.", {
      status: 401,
      headers: {
        ...SECURITY_HEADERS,
        "WWW-Authenticate": 'Basic realm="NEXUS operator console", charset="UTF-8"',
        "Cache-Control": "no-store",
      },
    });
  }

  const response = NextResponse.next();
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)"],
};
