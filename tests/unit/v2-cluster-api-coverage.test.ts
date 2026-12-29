import { readFile, readdir } from "node:fs/promises";
import { expect, it } from "vitest";

it("keeps every exported API handler behind a request drain barrier, including authentication", async () => {
  const root = new URL("../../src/app/api/", import.meta.url);
  const paths = (await readdir(root, { recursive: true })).filter((p) => p.endsWith("route.ts"));
  expect(paths.length).toBeGreaterThan(40);
  for (const path of paths) {
    const source = await readFile(new URL(path, root), "utf8");
    expect(source.includes("withRequestLog") || source.includes("trackClusterRequest"), path).toBe(true);
  }
  const auth = await readFile(new URL("auth/[...all]/route.ts", root), "utf8");
  expect(auth.match(/trackClusterRequest\(\s*\(\)\s*=>\s*getAuth\(\)\.handler\(request\)\s*\)/g)).toHaveLength(2);
  expect(auth).not.toContain("withRequestLog");
});

it("tracks SSR authentication without converting unavailable state to unauthenticated login", async () => {
  const source = await readFile(new URL("../../src/server/auth/access.ts", import.meta.url), "utf8");
  expect(source).toMatch(/trackClusterOperation\(\s*\(\)\s*=>\s*resolveIdentity\(headers\)/);
  expect(source).toContain("throw new ClusterUnavailableError()");
  expect(source).toContain("if (error instanceof AccessError) return null;");
  expect(source).not.toContain("withRequestLog(");
});
