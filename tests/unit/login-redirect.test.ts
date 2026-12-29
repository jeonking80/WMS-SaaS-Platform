import { describe, expect, it } from "vitest";
import { safeNextPath } from "../../src/app/login/redirect";

describe("safeNextPath", () => {
  it("allows internal relative paths and preserves query parameters", () => {
    expect(safeNextPath("/dashboard/v2", "/dashboard")).toBe("/dashboard/v2");
    expect(safeNextPath("/dashboard/v2?tab=orders", "/dashboard")).toBe("/dashboard/v2?tab=orders");
  });

  it("rejects external origins, protocol-relative URLs, backslashes, and control chars", () => {
    expect(safeNextPath("https://evil.example/phish", "/dashboard")).toBe("/dashboard");
    expect(safeNextPath("//evil.example/phish", "/dashboard")).toBe("/dashboard");
    expect(safeNextPath("/\\evil.example", "/dashboard")).toBe("/dashboard");
    expect(safeNextPath("/dashboard\r\nSet-Cookie: a=b", "/dashboard")).toBe("/dashboard");
    expect(safeNextPath("", "/dashboard")).toBe("/dashboard");
    expect(safeNextPath(undefined, "/dashboard")).toBe("/dashboard");
  });
});
