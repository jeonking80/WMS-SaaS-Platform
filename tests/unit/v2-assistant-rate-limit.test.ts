import { beforeEach, describe, expect, it } from "vitest";
import { checkAssistantRateLimit, resetAssistantRateLimits } from "../../src/server/v2/assistant/rate-limit";
import { DomainError } from "../../src/server/api";

describe("assistant rate limiter", () => {
  beforeEach(() => {
    resetAssistantRateLimits();
  });

  it("enforces per-user minute limit and recovers after the window expires", () => {
    const start = 1_700_000_000_000;
    const limits = { perUserPerMinute: 2, perTenantPerHour: 10 };
    checkAssistantRateLimit("tenant-a", "user-1", start, limits);
    checkAssistantRateLimit("tenant-a", "user-1", start + 1_000, limits);
    expect(() => checkAssistantRateLimit("tenant-a", "user-1", start + 2_000, limits)).toThrowError(DomainError);
    // Different user in the same tenant is unaffected by user-1's minute cap.
    checkAssistantRateLimit("tenant-a", "user-2", start + 2_000, limits);
    // Once 60s passes, user-1 can send requests again.
    checkAssistantRateLimit("tenant-a", "user-1", start + 61_000, limits);
  });

  it("enforces per-tenant hourly cap independently across tenants", () => {
    const start = 1_700_000_000_000;
    const limits = { perUserPerMinute: 10, perTenantPerHour: 3 };
    checkAssistantRateLimit("tenant-a", "user-1", start, limits);
    checkAssistantRateLimit("tenant-a", "user-2", start + 1_000, limits);
    checkAssistantRateLimit("tenant-a", "user-3", start + 2_000, limits);
    expect(() => checkAssistantRateLimit("tenant-a", "user-4", start + 3_000, limits)).toThrowError("ASSISTANT_BUSY");
    // Another tenant keeps its own isolated quota.
    checkAssistantRateLimit("tenant-b", "user-1", start + 3_000, limits);
  });
});
