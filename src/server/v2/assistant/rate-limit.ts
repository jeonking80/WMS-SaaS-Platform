import { DomainError } from "../../api";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const MAX_BUCKETS = 2000;

const userMinuteHits = new Map<string, number[]>();
const tenantHourHits = new Map<string, number[]>();

function positiveInt(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : fallback;
}

function pruneAndCount(store: Map<string, number[]>, key: string, windowMs: number, now: number): number[] {
  const cutoff = now - windowMs;
  const recent = (store.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
  if (recent.length > 0) {
    store.set(key, recent);
  } else {
    store.delete(key);
  }
  if (store.size > MAX_BUCKETS) {
    for (const [entryKey, timestamps] of store) {
      if (timestamps.every((timestamp) => timestamp <= cutoff)) store.delete(entryKey);
      if (store.size <= MAX_BUCKETS) break;
    }
  }
  return recent;
}

/** Enforces per-user (per minute) and per-tenant (per hour) LLM call caps to prevent runaway API spend. */
export function checkAssistantRateLimit(
  tenantId: string,
  userId: string,
  now = Date.now(),
  limits?: { perUserPerMinute?: number; perTenantPerHour?: number },
): void {
  const userLimit = limits?.perUserPerMinute ?? positiveInt(process.env.ASSISTANT_RATE_LIMIT_PER_MIN, 12, 120);
  const tenantLimit = limits?.perTenantPerHour ?? positiveInt(process.env.ASSISTANT_RATE_LIMIT_PER_HOUR, 60, 1000);

  const userKey = `${tenantId}:${userId}`;
  const userHits = pruneAndCount(userMinuteHits, userKey, MINUTE_MS, now);
  if (userHits.length >= userLimit) throw new DomainError(429, "ASSISTANT_BUSY");

  const tenantHits = pruneAndCount(tenantHourHits, tenantId, HOUR_MS, now);
  if (tenantHits.length >= tenantLimit) throw new DomainError(429, "ASSISTANT_BUSY");

  userHits.push(now);
  userMinuteHits.set(userKey, userHits);
  tenantHits.push(now);
  tenantHourHits.set(tenantId, tenantHits);
}

/** Clears in-memory sliding windows (intended for unit tests). */
export function resetAssistantRateLimits(): void {
  userMinuteHits.clear();
  tenantHourHits.clear();
}
