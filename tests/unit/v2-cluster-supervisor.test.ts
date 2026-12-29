import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workerCount, poolMaximum, poolPartition, workerEnvironment } from "../../deploy/web-process-options.mjs";
import { createSupervisor } from "../../deploy/cluster-supervisor.mjs";
import { clusterReadiness } from "../../deploy/cluster-readiness.mjs";
function fixture() {
  const cluster = Object.assign(new EventEmitter(), {
    SCHED_RR: 2,
    schedulingPolicy: 0,
    setupPrimary: vi.fn(),
    fork: vi.fn(),
  });
  let id = 0;
  cluster.fork.mockImplementation((env) =>
    Object.assign(new EventEmitter(), {
      id: ++id,
      env,
      isDead: () => false,
      isConnected: () => true,
      process: { pid: 1000 + id, kill: vi.fn() },
      send: vi.fn(),
    }),
  );
  const exit = vi.fn();
  const supervisor = createSupervisor(cluster, {
    exec: "/image/server.js",
    count: 2,
    environment: { NODE_ENV: "production" },
    exit,
  });
  return { cluster, exit, supervisor };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe("optional cluster configuration", () => {
  it("keeps single pool five and exactly partitions dual capacity three plus two", () => {
    expect(workerCount({})).toBe(1);
    expect(poolMaximum({})).toBe(5);
    expect(poolPartition(1)).toEqual([5]);
    expect(poolPartition(2)).toEqual([3, 2]);
    expect(poolPartition(2).reduce((a, b) => a + b)).toBe(5);
  });
  it.each(["0", "3", "02", "2.0", "NaN", ""])("rejects invalid worker count %s", (raw) =>
    expect(() => workerCount({ WMS_WEB_WORKERS: raw })).toThrow(),
  );
  it.each(["0", "6", "05", "1.5", "-1", ""])("rejects invalid per-process pool maximum %s", (raw) =>
    expect(() => poolMaximum({ WMS_DB_POOL_MAX: raw })).toThrow(),
  );
  it("excludes inherited Next development startup and manual signal flags without copying operations bindings", () => {
    const env = workerEnvironment(
      {
        NEXT_PRIVATE_WORKER: "1",
        NEXT_MANUAL_SIG_HANDLE: "1",
        NODE_UNIQUE_ID: "secret",
        __NEXT_PRIVATE_STANDALONE_CONFIG: "old",
        DATABASE_URL: "restricted-app-binding",
      },
      1,
      2,
    );
    expect(env.WMS_DB_POOL_MAX).toBe("2");
    expect(env.NEXT_PRIVATE_WORKER).toBeUndefined();
    expect(Object.hasOwn(env, "NEXT_PRIVATE_WORKER")).toBe(true);
    expect(env.NEXT_MANUAL_SIG_HANDLE).toBeUndefined();
    expect(env.NODE_UNIQUE_ID).toBeUndefined();
    expect(env.__NEXT_PRIVATE_STANDALONE_CONFIG).toBeUndefined();
    expect(() => workerEnvironment({ MIGRATION_DATABASE_URL: "private" }, 0, 3)).toThrow();
    expect(() => workerEnvironment({ NODE_OPTIONS: "--require arbitrary" }, 0, 3)).toThrow();
  });
});
describe("cluster lifecycle and aggregate readiness", () => {
  it("is not ready until both current workers listen and pass local readiness; stale reports expire", () => {
    vi.useFakeTimers();
    const { cluster, supervisor } = fixture();
    supervisor.start();
    const [a, b] = cluster.fork.mock.results.map((x) => x.value);
    cluster.emit("listening", a);
    cluster.emit("listening", b);
    cluster.emit("message", a, { type: "wms.cluster.health.report", nonce: "a", healthy: true });
    expect(supervisor.health()).toBe(false);
    cluster.emit("message", b, { type: "wms.cluster.health.report", nonce: "b", healthy: true });
    expect(supervisor.health()).toBe(true);
    vi.advanceTimersByTime(45001);
    expect(supervisor.health()).toBe(false);
  });
  it("respawns only the exited slot with its original pool size, never a third live worker", () => {
    vi.useFakeTimers();
    const { cluster, supervisor } = fixture();
    supervisor.start();
    const first = cluster.fork.mock.results[0].value;
    expect(cluster.fork).toHaveBeenCalledTimes(2);
    cluster.emit("exit", first, 1);
    expect(supervisor.snapshot().slots[0].workerId).toBeNull();
    expect(cluster.fork).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(250);
    expect(cluster.fork).toHaveBeenCalledTimes(3);
    expect(cluster.fork.mock.calls[2][0].WMS_DB_POOL_MAX).toBe("3");
    expect(supervisor.snapshot().slots.filter((s) => s.workerId !== null)).toHaveLength(2);
  });
  it("marks stopping before child signals, cancels respawn and waits for exits", () => {
    vi.useFakeTimers();
    const { cluster, exit, supervisor } = fixture();
    supervisor.start();
    const [a, b] = cluster.fork.mock.results.map((x) => x.value);
    a.send.mockImplementation(() => expect(supervisor.snapshot().stopping).toBe(true));
    supervisor.stop();
    const drain = a.send.mock.calls.find((x: any) => x[0].type === "wms.cluster.drain")![0];
    expect(a.process.kill).not.toHaveBeenCalled();
    cluster.emit("message", a, { type: "wms.cluster.drain.ready", nonce: drain.nonce });
    expect(a.process.kill).toHaveBeenCalledWith("SIGTERM");
    cluster.emit("exit", a, 143, null);
    expect(exit).not.toHaveBeenCalled();
    const other = b.send.mock.calls.find((x: any) => x[0].type === "wms.cluster.drain")![0];
    cluster.emit("message", b, { type: "wms.cluster.drain.ready", nonce: other.nonce });
    cluster.emit("exit", b, 0, null);
    expect(exit).toHaveBeenCalledWith(0);
    vi.advanceTimersByTime(10000);
    expect(cluster.fork).toHaveBeenCalledTimes(2);
  });
  it.each([
    { ack: false, code: 0, signal: null },
    { ack: true, code: 1, signal: null },
    { ack: true, code: null, signal: "SIGTERM" },
    { ack: true, code: 143, signal: "SIGKILL" },
  ])("fails planned stop for interrupted or unexpected exits %j", (scenario) => {
    vi.useFakeTimers();
    const { cluster, exit, supervisor } = fixture();
    supervisor.start();
    const workers = cluster.fork.mock.results.map((x) => x.value);
    supervisor.stop();
    for (const worker of workers) {
      const message = worker.send.mock.calls.find((x: any) => x[0].type === "wms.cluster.drain")![0];
      if (scenario.ack) cluster.emit("message", worker, { type: "wms.cluster.drain.ready", nonce: message.nonce });
      cluster.emit("exit", worker, scenario.code, scenario.signal);
    }
    expect(exit).toHaveBeenCalledWith(1);
  });
  it("cancels an already-processed replacement and cleanly drains the remaining worker", () => {
    vi.useFakeTimers();
    const { cluster, exit, supervisor } = fixture();
    supervisor.start();
    const [a, b] = cluster.fork.mock.results.map((x) => x.value);
    cluster.emit("exit", a, 1, null);
    supervisor.stop();
    const message = b.send.mock.calls.find((x: any) => x[0].type === "wms.cluster.drain")![0];
    cluster.emit("message", b, { type: "wms.cluster.drain.ready", nonce: message.nonce });
    cluster.emit("exit", b, 143, null);
    expect(exit).toHaveBeenCalledWith(0);
    vi.advanceTimersByTime(10000);
    expect(cluster.fork).toHaveBeenCalledTimes(2);
  });
  it("rejects a wrong drain nonce and sends termination only once for a valid acknowledgement", () => {
    vi.useFakeTimers();
    const { cluster, exit, supervisor } = fixture();
    supervisor.start();
    const [a, b] = cluster.fork.mock.results.map((x) => x.value);
    supervisor.stop();
    const message = a.send.mock.calls.find((x: any) => x[0].type === "wms.cluster.drain")![0];
    cluster.emit("message", a, { type: "wms.cluster.drain.ready", nonce: "wrong" });
    expect(a.process.kill).not.toHaveBeenCalled();
    cluster.emit("exit", a, 0, null);
    const other = b.send.mock.calls.find((x: any) => x[0].type === "wms.cluster.drain")![0];
    cluster.emit("message", b, { type: "wms.cluster.drain.ready", nonce: other.nonce });
    cluster.emit("message", b, { type: "wms.cluster.drain.ready", nonce: other.nonce });
    expect(b.process.kill).toHaveBeenCalledTimes(1);
    cluster.emit("exit", b, 143, null);
    expect(exit).toHaveBeenCalledWith(1);
  });
  it("bounds a crash loop and stops the other worker rather than respawning indefinitely", () => {
    vi.useFakeTimers();
    const { cluster, supervisor } = fixture();
    supervisor.start();
    for (let n = 0; n < 6; n++) {
      const worker = cluster.fork.mock.results.at(-1)!.value;
      cluster.emit("exit", worker, 1);
      vi.advanceTimersByTime(5000);
    }
    expect(supervisor.snapshot().stopping).toBe(true);
    expect(cluster.fork.mock.calls.length).toBeLessThanOrEqual(7);
  });
  it("fails aggregate readiness on disconnect and ignores health reports from an old exited generation", () => {
    vi.useFakeTimers();
    const { cluster, supervisor } = fixture();
    supervisor.start();
    const old = cluster.fork.mock.results[0].value;
    cluster.emit("disconnect", old);
    expect(supervisor.health()).toBe(false);
    cluster.emit("exit", old, 1);
    vi.advanceTimersByTime(250);
    cluster.emit("message", old, { type: "wms.cluster.health.report", nonce: "old", healthy: true });
    expect(supervisor.snapshot().slots[0].healthy).toBe(false);
  });

  it("fails stop on worker spawn errors and bounds shutdown even when no exit event arrives", () => {
    vi.useFakeTimers();
    const { cluster, exit, supervisor } = fixture();
    supervisor.start();
    const worker = cluster.fork.mock.results[0].value;
    worker.emit("error", Error("spawn"));
    expect(supervisor.snapshot().stopping).toBe(true);
    vi.advanceTimersByTime(60000);
    expect(exit).toHaveBeenCalledWith(1);
  });
  it("does not fork a second generation when start is called twice", () => {
    vi.useFakeTimers();
    const { cluster, supervisor } = fixture();
    supervisor.start();
    expect(() => supervisor.start()).toThrow();
    expect(cluster.fork).toHaveBeenCalledTimes(2);
  });
  it("preserves unmanaged readiness and returns false on managed IPC failure", async () => {
    expect(await clusterReadiness(true, { env: {} } as NodeJS.Process)).toBe(true);
    expect(
      await clusterReadiness(true, {
        env: { WMS_CLUSTER_MANAGED: "1" },
        connected: false,
      } as unknown as NodeJS.Process),
    ).toBe(false);
  });
});
