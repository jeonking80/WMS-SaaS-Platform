import { EventEmitter } from "node:events";
import { describe, it, expect, vi } from "vitest";
import {
  installClusterLifecycle,
  trackClusterRequest,
  trackClusterOperation,
  clusterLifecycleReady,
} from "../../deploy/cluster-request-lifecycle.mjs";
function runtime() {
  return Object.assign(new EventEmitter(), {
    env: { WMS_CLUSTER_MANAGED: "1" },
    connected: true,
    send: vi.fn(),
  }) as unknown as NodeJS.Process & EventEmitter;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
describe("managed API request drain barrier", () => {
  it("fails closed when preload state is absent and preserves the unmanaged original Promise", async () => {
    const r = runtime(),
      operation = vi.fn(async () => new Response("secret"));
    const result = await trackClusterRequest(operation, r, {});
    expect(result.status).toBe(503);
    expect(operation).not.toHaveBeenCalled();
    const original = Promise.resolve(new Response("ok"));
    expect(trackClusterRequest(() => original, { env: {} } as NodeJS.Process, {})).toBe(original);
  });
  it("retains an original handler Promise after HTTP disconnect and waits for telemetry before acknowledging drain", async () => {
    const r = runtime(),
      globals = {},
      business = deferred<void>(),
      telemetry = deferred<void>();
    installClusterLifecycle(r, globals);
    const original = trackClusterRequest(
      async () => {
        await business.promise;
        await telemetry.promise;
        return new Response("committed");
      },
      r,
      globals,
    );
    r.emit("message", { type: "wms.cluster.drain", nonce: "drain" });
    expect(clusterLifecycleReady(r, globals)).toBe(false);
    expect(r.send).not.toHaveBeenCalled();
    const rejected = vi.fn(async () => new Response("new mutation"));
    expect((await trackClusterRequest(rejected, r, globals)).status).toBe(503);
    expect(rejected).not.toHaveBeenCalled();
    business.resolve(undefined);
    await Promise.resolve();
    expect(r.send).not.toHaveBeenCalled();
    telemetry.resolve(undefined);
    expect(await (await original).text()).toBe("committed");
    expect(r.send).toHaveBeenCalledWith({ type: "wms.cluster.drain.ready", nonce: "drain" }, expect.any(Function));
  });
  it("settles thrown handlers before acknowledgement without swallowing the exception", async () => {
    const r = runtime(),
      globals = {};
    installClusterLifecycle(r, globals);
    const failure = Error("original");
    await expect(
      trackClusterRequest(
        async () => {
          throw failure;
        },
        r,
        globals,
      ),
    ).rejects.toBe(failure);
    r.emit("message", { type: "wms.cluster.drain", nonce: "done" });
    expect(r.send).toHaveBeenCalledWith({ type: "wms.cluster.drain.ready", nonce: "done" }, expect.any(Function));
  });
  it("allows nested auth work from an admitted request after drain starts, but rejects a new independent auth lookup", async () => {
    const r = runtime(),
      globals = {},
      continueRequest = deferred<void>();
    installClusterLifecycle(r, globals);
    const original = trackClusterRequest(
      async () => {
        await continueRequest.promise;
        const identity = await trackClusterOperation(
          async () => ({ id: "authorized" }),
          () => {
            throw Error("must not reject admitted work");
          },
          r,
          globals,
        );
        return new Response(identity.id);
      },
      r,
      globals,
    );
    r.emit("message", { type: "wms.cluster.drain", nonce: "nested" });
    await expect(
      trackClusterOperation(
        async () => ({ id: "new" }),
        () => {
          throw Error("unavailable");
        },
        r,
        globals,
      ),
    ).rejects.toThrow("unavailable");
    continueRequest.resolve(undefined);
    expect(await (await original).text()).toBe("authorized");
    expect(r.send).toHaveBeenCalledWith({ type: "wms.cluster.drain.ready", nonce: "nested" }, expect.any(Function));
  });

  it("rejects a detached descendant after its originating admission settles and drain is acknowledged", async () => {
    const r = runtime(),
      globals = {},
      trigger = deferred<void>();
    installClusterLifecycle(r, globals);
    const mutation = vi.fn(async () => new Response("must not run"));
    let descendant!: Promise<Response>;
    await trackClusterRequest(
      async () => {
        descendant = (async () => {
          await trigger.promise;
          return trackClusterRequest(mutation, r, globals);
        })();
        return new Response("outer complete");
      },
      r,
      globals,
    );
    r.emit("message", { type: "wms.cluster.drain", nonce: "late" });
    expect(r.send).toHaveBeenCalledWith({ type: "wms.cluster.drain.ready", nonce: "late" }, expect.any(Function));
    trigger.resolve(undefined);
    expect((await descendant).status).toBe(503);
    expect(mutation).not.toHaveBeenCalled();
  });
  it("holds the barrier for an unawaited tracked child after the parent Promise settles", async () => {
    const r = runtime(),
      globals = {},
      finishChild = deferred<void>();
    installClusterLifecycle(r, globals);
    let child!: Promise<Response>;
    await trackClusterRequest(
      async () => {
        child = trackClusterRequest(
          async () => {
            await finishChild.promise;
            return new Response("child done");
          },
          r,
          globals,
        );
        return new Response("parent done");
      },
      r,
      globals,
    );
    r.emit("message", { type: "wms.cluster.drain", nonce: "child" });
    expect(r.send).not.toHaveBeenCalled();
    finishChild.resolve(undefined);
    await child;
    expect(r.send).toHaveBeenCalledWith({ type: "wms.cluster.drain.ready", nonce: "child" }, expect.any(Function));
  });
  it("gives rejected managed API requests distinct server correlations and logs no request/body data", async () => {
    const r = runtime(),
      logs = vi.spyOn(console, "info").mockImplementation(() => {}),
      operation = vi.fn(async () => new Response("private-body"));
    try {
      const a = await trackClusterRequest(operation, r, {}),
        b = await trackClusterRequest(operation, r, {});
      expect(a.status).toBe(503);
      expect(a.headers.get("x-request-id")).toMatch(/^[a-f0-9-]{36}$/);
      expect(a.headers.get("x-request-id")).not.toBe(b.headers.get("x-request-id"));
      expect(operation).not.toHaveBeenCalled();
      for (const call of logs.mock.calls) {
        const value = JSON.parse(String(call[0]));
        expect(Object.keys(value).sort()).toEqual(["code", "event", "request_id", "status"]);
        expect(String(call[0])).not.toContain("private-body");
      }
    } finally {
      logs.mockRestore();
    }
  });
});
