/**
 * In-memory fixed-window rate limiter for gateway token brute-force protection.
 * State lives only in this Node.js process; it resets on restart.
 */

const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURES = 10;
/** Strict hard cap on tracked keys; requests fail closed once the map is full. */
const MAX_ENTRIES = 5_000;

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

function retryAfterForWindow(windowStart: number, now: number): number {
  return Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000));
}

function secondsUntilSlotFrees(records: Map<string, FailureRecord>, now: number): number {
  let earliestWindowStart = Number.POSITIVE_INFINITY;
  for (const record of records.values()) {
    if (record.windowStart < earliestWindowStart) earliestWindowStart = record.windowStart;
  }
  if (!Number.isFinite(earliestWindowStart)) return Math.ceil(WINDOW_MS / 1000);
  return retryAfterForWindow(earliestWindowStart, now);
}

/** Expire stale entries when full; returns false if the hard cap is still reached. */
function ensureCapacityForNewKey(records: Map<string, FailureRecord>, now: number): boolean {
  if (records.size < MAX_ENTRIES) return true;
  pruneExpired(now, records);
  return records.size < MAX_ENTRIES;
}

export interface RateLimitStatus {
  limited: boolean;
  retryAfterSeconds: number;
}

export function checkRateLimit(key: string, now = Date.now()): RateLimitStatus {
  const records = store();
  const record = records.get(key);
  if (record) {
    if (now - record.windowStart >= WINDOW_MS) {
      records.delete(key);
      return { limited: false, retryAfterSeconds: 0 };
    }
    if (record.failures >= MAX_FAILURES) {
      return {
        limited: true,
        retryAfterSeconds: retryAfterForWindow(record.windowStart, now),
      };
    }
    return { limited: false, retryAfterSeconds: 0 };
  }

  // New key: once the table is full and cannot be pruned, fail closed instead
  // of growing the map or evicting already-blocked IP records.
  if (!ensureCapacityForNewKey(records, now)) {
    return { limited: true, retryAfterSeconds: secondsUntilSlotFrees(records, now) };
  }
  return { limited: false, retryAfterSeconds: 0 };
}

export function recordAuthFailure(key: string, now = Date.now()): void {
  const records = store();
  const record = records.get(key);
  if (record) {
    if (now - record.windowStart >= WINDOW_MS) {
      records.set(key, { failures: 1, windowStart: now });
      return;
    }
    record.failures += 1;
    return;
  }

  // Never insert a new key beyond the hard cap.
  if (!ensureCapacityForNewKey(records, now)) return;
  records.set(key, { failures: 1, windowStart: now });
}

export function clearAuthFailures(key: string): void {
  store().delete(key);
}
