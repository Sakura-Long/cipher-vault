/**
 * In-memory fixed-window rate limiter for gateway token brute-force protection.
 * State lives only in this Node.js process; it resets on restart.
 */

const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_TRACKED_KEYS = 5_000;

interface FailureRecord {
  failures: number;
  windowStart: number;
}

const globalForRateLimit = globalThis as unknown as {
  __cipherVaultAuthFailures?: Map<string, FailureRecord>;
};

function store(): Map<string, FailureRecord> {
  if (!globalForRateLimit.__cipherVaultAuthFailures) {
    globalForRateLimit.__cipherVaultAuthFailures = new Map();
  }
  return globalForRateLimit.__cipherVaultAuthFailures;
}

function pruneExpired(now: number, records: Map<string, FailureRecord>): void {
  for (const [key, record] of records) {
    if (now - record.windowStart >= WINDOW_MS) records.delete(key);
  }
}

export interface RateLimitStatus {
  limited: boolean;
  retryAfterSeconds: number;
}

export function checkRateLimit(key: string, now = Date.now()): RateLimitStatus {
  const records = store();
  const record = records.get(key);
  if (!record) return { limited: false, retryAfterSeconds: 0 };
  if (now - record.windowStart >= WINDOW_MS) {
    records.delete(key);
    return { limited: false, retryAfterSeconds: 0 };
  }
  if (record.failures >= MAX_FAILURES) {
    return {
      limited: true,
      retryAfterSeconds: Math.max(1, Math.ceil((record.windowStart + WINDOW_MS - now) / 1000)),
    };
  }
  return { limited: false, retryAfterSeconds: 0 };
}

export function recordAuthFailure(key: string, now = Date.now()): void {
  const records = store();
  if (records.size >= MAX_TRACKED_KEYS) pruneExpired(now, records);
  const record = records.get(key);
  if (!record || now - record.windowStart >= WINDOW_MS) {
    records.set(key, { failures: 1, windowStart: now });
    return;
  }
  record.failures += 1;
}

export function clearAuthFailures(key: string): void {
  store().delete(key);
}
