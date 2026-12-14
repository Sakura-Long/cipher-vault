import { timingSafeEqual, createHash } from "node:crypto";
import { checkRateLimit, clearAuthFailures, recordAuthFailure } from "@/lib/rate-limit";

export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
} as const;

export type AccessGuardResult =
  | { ok: true }
  | {
      ok: false;
      status: 401 | 429 | 500;
      body: { ok: false; error: string };
      headers?: Record<string, string>;
    };

function safeTokenEquals(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function getClientIp(request: Request): string {
  // The trusted reverse proxy (Nginx) overwrites X-Real-IP with $remote_addr.
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  // X-Forwarded-For may carry client-forged entries on the left; the trusted
  // proxy appends the real source address on the right, so only the last
  // non-empty entry is trustworthy. Never use the first element.
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  return "unknown";
}

/**
 * Verifies the X-Access-Token gateway header with per-IP brute-force throttling.
 * Never reveals whether the server token exists or how close a guess was.
 */
export function verifyAccess(request: Request): AccessGuardResult {
  const expected = process.env.ACCESS_GATE_TOKEN;
  if (!expected) {
    return {
      ok: false,
      status: 500,
      body: { ok: false, error: "服务器未配置 ACCESS_GATE_TOKEN。" },
    };
  }

  const clientKey = getClientIp(request);
  const limit = checkRateLimit(clientKey);
  if (limit.limited) {
    return {
      ok: false,
      status: 429,
      body: { ok: false, error: "尝试次数过多，请稍后再试。" },
      headers: { "Retry-After": String(limit.retryAfterSeconds) },
    };
  }

  const provided = request.headers.get("x-access-token") ?? "";
  if (!safeTokenEquals(provided, expected)) {
    recordAuthFailure(clientKey);
    return {
      ok: false,
      status: 401,
      body: { ok: false, error: "网关口令无效。" },
    };
  }

  clearAuthFailures(clientKey);
  return { ok: true };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...extraHeaders },
  });
}
