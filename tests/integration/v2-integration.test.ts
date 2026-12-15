import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { mkdirSync, writeFileSync } from "node:fs";
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { migrate } from "../../scripts/db-migrate.mjs";
import type { Identity } from "../../src/server/auth/access";
const state = vi.hoisted(() => ({ pool: undefined as pg.Pool | undefined }));
vi.mock("../../src/server/db/pool", () => ({ getPool: () => state.pool }));
import { withTenant } from "../../src/server/db/tenant";
import {
  acceptEvent,
  listEvents,
  processEvents,
  retryEvent,
  type IntegrationIdentity,
} from "../../src/server/v2/integration";
import { parseEvent, type IntegrationEvent } from "../../src/server/v2/integration/contract";
import { authenticateV2Machine, tokenHash } from "../../src/server/v2/access";
import { POST as processPost } from "../../src/app/api/v2/integration/process/route";
import { POST as eventPost, GET as eventGet } from "../../src/app/api/v2/integration/events/route";
import { GET as connectionGet } from "../../src/app/api/v2/integration/connection/route";
import { POST as workflowPost, GET as workflowGet } from "../../src/app/api/v2/workflow/route";
import { GET as ledgerGet } from "../../src/app/api/v2/workflow/ledger/route";
import { openStore } from "../../apps/simulator/store.mjs";
import { createRunner } from "../../apps/simulator/runner.mjs";
const url = process.env.TEST_DATABASE_URL;
if (!url || !decodeURIComponent(new URL(url).pathname).endsWith("_test"))
  throw Error("Dedicated _test PostgreSQL required");
const schema = "integration_" + randomUUID().replaceAll("-", ""),
  role = "int_" + randomUUID().replaceAll("-", ""),
  password = randomBytes(24).toString("hex");
const owner = new pg.Pool({ connectionString: url });
const appUrl = new URL(url);
appUrl.username = role;
appUrl.password = password;
const tenant = randomUUID(),
  foreign = randomUUID(),
  warehouse = randomUUID(),
  otherWarehouse = randomUUID(),
  actor = randomUUID(),
  item = randomUUID(),
  key = randomUUID(),
  key2 = randomUUID();
const partner = randomUUID(),
  destination = randomUUID(),
  expectedAt = "2026-11-01T00:00:00Z";
const secret = `wms_${tenant}.${key}.${randomBytes(32).toString("base64url")}`;
const admin: Identity = {
  tenant: { id: tenant, name: "Test" },
  user: { id: actor, name: "Admin", email: actor + "@example.test" },
  role: "admin",
};
const source: IntegrationIdentity = {
  ...admin,
  user: { id: "machine:" + key, name: "Source", email: "" },
  role: "worker",
  sourceSystem: "SUPPLIER",
  keyId: key,
};
const secondSource = { ...source, user: { ...source.user, id: "machine:" + key2 }, sourceSystem: "OTHER", keyId: key2 };
let roleCreated = false;
const tx = <T>(fn: (c: pg.PoolClient) => Promise<T>) => withTenant(tenant, fn);
function event(extra: Partial<IntegrationEvent> = {}): IntegrationEvent {
  return parseEvent({
    schema_version: "2.0",
    event_id: randomUUID(),
    source_system: "SUPPLIER",
    external_entity_id: randomUUID(),
    revision: 1,
    event_type: "receipt.create",
    occurred_at: new Date().toISOString(),
    correlation_id: "TEST",
    warehouse_id: warehouse,
    ...extra,
    payload: {
      supplier_id: partner,
      expected_at: expectedAt,
      delivery: { partner_id: partner, delivery_destination_id: destination },
      due_at: expectedAt,
      lines: [{ item_id: item, quantity: 100 }],
      ...extra.payload,
    },
  });
}
beforeAll(async () => {
  process.env.WMS_ENVIRONMENT = "test";
  await owner.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${pg.escapeLiteral(password)}`);
  roleCreated = true;
  await migrate(url, {
    schema,
    migrationsSchema: schema,
    createSchema: true,
    createMigrationsSchema: true,
    log: () => {},
  });
  await owner.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA "${schema}" TO "${role}"`);
  await owner.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA "${schema}" TO "${role}"`);
  await owner.query(`INSERT INTO "${schema}".tenants(id,name,is_test) VALUES($1,'Test',true),($2,'Foreign',true)`, [
    tenant,
    foreign,
  ]);
  await owner.query(`INSERT INTO "${schema}"."user"(id,name,email) VALUES($1,'Admin',$2)`, [actor, admin.user.email]);
  await owner.query(`INSERT INTO "${schema}".memberships(user_id,tenant_id,role) VALUES($1,$2,'admin')`, [
    actor,
    tenant,
  ]);
  state.pool = new pg.Pool({ connectionString: appUrl.toString(), options: `-c search_path=${schema}`, max: 4 });
  await tx(async (c) => {
    await c.query("INSERT INTO warehouses(id,tenant_id,code,name) VALUES($1,$2,'ONE','One'),($3,$2,'TWO','Two')", [
      warehouse,
      tenant,
      otherWarehouse,
    ]);
    await c.query("INSERT INTO items(id,tenant_id,code,name) VALUES($1,$2,'SKU','SKU')", [item, tenant]);
    await c.query(
      "INSERT INTO business_partners(id,tenant_id,code,name,supplier,customer) VALUES($1,$2,'SIM','SIM',true,true)",
      [partner, tenant],
    );
    await c.query(
      "INSERT INTO delivery_destinations(id,tenant_id,partner_id,recipient_name,name,address_line1) VALUES($1,$2,$3,'SIM','SIM','Synthetic test address')",
      [destination, tenant, partner],
    );
    for (const [id, system] of [
      [key, "SUPPLIER"],
      [key2, "OTHER"],
    ]) {
      await c.query(
        `INSERT INTO v2_machine_keys(id,tenant_id,name,source_system,environment,kind,scopes,token_hash,expires_at,created_by) VALUES($1,$2,'source',$3,'test','integration',ARRAY['integration:event','integration:read'],$4,now()+interval '1 day',$5)`,
        [id, tenant, system, id === key ? tokenHash(secret) : "1".repeat(64), actor],
      );
      await c.query("INSERT INTO v2_machine_warehouses(tenant_id,key_id,warehouse_id) VALUES($1,$2,$3)", [
        tenant,
        id,
        warehouse,
      ]);
    }
  });
}, 30000);
afterAll(async () => {
  await state.pool?.end();
  try {
    await owner.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    if (roleCreated) await owner.query(`DROP ROLE "${role}"`);
    await owner.end();
  }
});
describe("durable external integration PostgreSQL and authorization", () => {
  it("persists an accepted event before any work and returns original results after duplicate/restart", async () => {
    const input = event();
    const accepted = await acceptEvent(source, input);
    expect(accepted).toMatchObject({ replayed: false, event: { status: "accepted" } });
    expect((await tx((c) => c.query("SELECT count(*)::int AS n FROM v2_workflow_state"))).rows[0].n).toBe(0);
    const replay = await acceptEvent(source, { ...input, payload: structuredClone(input.payload) });
    expect(replay.event.id).toBe(accepted.event.id);
    expect(replay.replayed).toBe(true);
    await expect(acceptEvent(source, { ...input, payload: { lines: [] } })).rejects.toMatchObject({
      code: "EVENT_CONTENT_CONFLICT",
    });
    const semantic = await acceptEvent(source, { ...input, event_id: randomUUID() });
    expect(semantic.event.id).toBe(accepted.event.id);
    await state.pool!.end();
    state.pool = new pg.Pool({ connectionString: appUrl.toString(), options: `-c search_path=${schema}`, max: 4 });
    await processEvents(admin, warehouse);
    expect((await listEvents(source, warehouse, { eventId: input.event_id })).events[0]).toMatchObject({
      status: "applied",
      reason: null,
    });
    expect((await tx((c) => c.query("SELECT count(*)::int AS n FROM v2_workflow_requests"))).rows[0].n).toBe(1);
  });
  it("waits for missing revisions, applies 1/2/3 once and does not regress current state", async () => {
    const external = randomUUID(),
      line = randomUUID();
    const update3 = event({
      external_entity_id: external,
      event_type: "order.update",
      revision: 3,
      payload: { lines: [{ id: line, item_id: item, quantity: 30 }] },
    });
    await acceptEvent(source, update3);
    await processEvents(admin, warehouse);
    expect((await listEvents(source, warehouse, { eventId: update3.event_id })).events[0]).toMatchObject({
      status: "dependency_wait",
      reason: "MISSING_PREVIOUS_REVISION",
    });
    await acceptEvent(
      source,
      event({
        external_entity_id: external,
        event_type: "order.create",
        payload: { lines: [{ id: line, item_id: item, quantity: 10 }] },
      }),
    );
    await processEvents(admin, warehouse);
    await acceptEvent(
      source,
      event({
        external_entity_id: external,
        event_type: "order.update",
        revision: 2,
        payload: { lines: [{ id: line, item_id: item, quantity: 20 }] },
      }),
    );
    await processEvents(admin, warehouse, 50);
    expect((await listEvents(source, warehouse, { eventId: update3.event_id })).events[0].status).toBe("applied");
    const saved = (await tx((c) => c.query("SELECT state FROM v2_workflow_state WHERE warehouse_id=$1", [warehouse])))
      .rows[0].state;
    expect(
      saved.orders.find((x: { external_id: string }) => x.external_id === "SUPPLIER:" + external).lines[0].quantity,
    ).toBe(30);
    await expect(
      acceptEvent(source, { ...update3, event_id: randomUUID(), payload: { lines: [] } }),
    ).rejects.toMatchObject({ code: "REVISION_CONTENT_CONFLICT" });
  });
  it("isolates source results and source-specific UUID event IDs even within one tenant", async () => {
    const first = event();
    await acceptEvent(source, first);
    const other = event({ event_id: first.event_id, source_system: "OTHER" });
    await acceptEvent(secondSource, other);
    await processEvents(admin, warehouse);
    const a = await listEvents(source, warehouse, { eventId: first.event_id }),
      b = await listEvents(secondSource, warehouse, { eventId: first.event_id });
    expect(a.events).toHaveLength(1);
    expect(b.events).toHaveLength(1);
    expect(a.events[0].id).not.toBe(b.events[0].id);
    expect(a.events[0].status).toBe("applied");
    expect(b.events[0].status).toBe("applied");
    expect((await listEvents({ ...admin, tenant: { id: foreign, name: "Foreign" } }, warehouse)).events).toHaveLength(
      0,
    );
    expect((await listEvents(source, otherWarehouse)).events).toHaveLength(0);
    await expect(acceptEvent(source, event({ source_system: "OTHER" }))).rejects.toMatchObject({ status: 403 });
  });
  it("rolls back every workflow effect when durable integration result cannot be recorded, then retries the same event", async () => {
    const input = event();
    const accepted = await acceptEvent(source, input);
    await owner.query(
      `CREATE FUNCTION "${schema}".injected_integration_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.external_entity_id='${input.external_entity_id}' AND NEW.revision>0 THEN RAISE EXCEPTION 'injected atomic result failure'; END IF;RETURN NEW;END$$`,
    );
    await owner.query(
      `CREATE TRIGGER injected_integration_failure BEFORE UPDATE ON "${schema}".v2_integration_entities FOR EACH ROW EXECUTE FUNCTION "${schema}".injected_integration_failure()`,
    );
    await processEvents(admin, warehouse);
    expect((await listEvents(source, warehouse, { eventId: input.event_id })).events[0]).toMatchObject({
      status: "retry_wait",
      attempts: 1,
    });
    expect(
      (await tx((c) => c.query("SELECT request_id FROM v2_workflow_requests WHERE request_id=$1", [accepted.event.id])))
        .rowCount,
    ).toBe(0);
    const snapshot = (
      await tx((c) => c.query("SELECT state FROM v2_workflow_state WHERE warehouse_id=$1", [warehouse]))
    ).rows[0].state;
    expect(
      snapshot.receipts.some((r: { external_id: string }) => r.external_id === "SUPPLIER:" + input.external_entity_id),
    ).toBe(false);
    await owner.query(`DROP TRIGGER injected_integration_failure ON "${schema}".v2_integration_entities`);
    await retryEvent(admin, warehouse, accepted.event.id);
    await processEvents(admin, warehouse);
    expect((await listEvents(source, warehouse, { eventId: input.event_id })).events[0].status).toBe("applied");
    expect(
      (await tx((c) => c.query("SELECT request_id FROM v2_workflow_requests WHERE request_id=$1", [accepted.event.id])))
        .rowCount,
    ).toBe(1);
  });
  it("commits business rejection without partially creating an invalid multi-line object", async () => {
    const input = event({
      payload: {
        lines: [
          { item_id: item, quantity: 5 },
          { item_id: randomUUID(), quantity: 2 },
        ],
      },
    });
    const accepted = await acceptEvent(source, input);
    await processEvents(admin, warehouse);
    expect((await listEvents(source, warehouse, { eventId: input.event_id })).events[0]).toMatchObject({
      status: "business_rejected",
    });
    expect(
      (await tx((c) => c.query("SELECT 1 FROM v2_workflow_requests WHERE request_id=$1", [accepted.event.id])))
        .rowCount,
    ).toBe(0);
  });
  it("limits tenant queues across sources and exempts exact duplicate polling/replay from new-event budgets", async () => {
    await tx((c) =>
      c.query("UPDATE v2_integration_limits SET queue_limit=1,rate_per_minute=1,window_count=0,window_start=now()"),
    );
    const input = event();
    await acceptEvent(source, input);
    await expect(acceptEvent(secondSource, event({ source_system: "OTHER" }))).rejects.toMatchObject({
      status: 429,
      retryAfter: expect.any(Number),
    });
    expect((await acceptEvent(source, input)).replayed).toBe(true);
    await processEvents(admin, warehouse);
    await tx((c) => c.query("UPDATE v2_integration_limits SET queue_limit=10000,rate_per_minute=600,window_count=0"));
  });
  it("retains immutable event identity, enforces RLS and blocks revoked source keys at the next processing request", async () => {
    const input = event();
    const accepted = await acceptEvent(source, input);
    await expect(
      tx((c) => c.query("UPDATE v2_integration_events SET payload=$2 WHERE id=$1", [accepted.event.id, {}])),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      tx((c) => c.query("DELETE FROM v2_integration_events WHERE id=$1", [accepted.event.id])),
    ).rejects.toMatchObject({ code: "23514" });
    expect((await state.pool!.query("SELECT id FROM v2_integration_events")).rows).toHaveLength(0);
    await tx((c) => c.query("UPDATE v2_machine_keys SET revoked_at=now() WHERE id=$1", [key]));
    await processEvents(admin, warehouse);
    expect((await listEvents(source, warehouse, { eventId: input.event_id })).events[0]).toMatchObject({
      status: "business_rejected",
      reason: "INVALID_MACHINE_KEY",
    });
    await expect(
      authenticateV2Machine(new Headers({ authorization: "Bearer " + secret }), "integration:read", warehouse),
    ).rejects.toMatchObject({ status: 401 });
    await tx((c) => c.query("UPDATE v2_machine_keys SET revoked_at=NULL WHERE id=$1", [key]));
  });
  it("separates external supply from queue processing and physical worker permissions", async () => {
    const response = await processPost(
      new Request("http://localhost/api/v2/integration/process", {
        method: "POST",
        headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
        body: JSON.stringify({ warehouse_id: warehouse }),
      }),
    );
    expect(response.status).toBe(403);
    await expect(
      authenticateV2Machine(new Headers({ authorization: "Bearer " + secret }), "write", warehouse),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      authenticateV2Machine(new Headers({ authorization: "Bearer " + secret }), "integration:read", otherWarehouse),
    ).rejects.toMatchObject({ status: 403 });
    process.env.WMS_ENVIRONMENT = "production";
    await expect(
      authenticateV2Machine(new Headers({ authorization: "Bearer " + secret }), "integration:read", warehouse),
    ).rejects.toMatchObject({ status: 403 });
    process.env.WMS_ENVIRONMENT = "test";
  });
  it("runs the independent SQLite simulator against real WMS API handlers and PostgreSQL, including response loss and damage replacement", async () => {
    const tokens: Record<string, string> = {};
    for (const [label, kind, scopes, keyRole] of [
      ["process", "integration", ["integration:process"], "worker"],
      ["worker", "automation", ["read", "write"], "worker"],
      ["approver", "automation", ["read", "approve"], "supervisor"],
    ] as const) {
      const id = randomUUID(),
        token = `wms_${tenant}.${id}.${randomBytes(32).toString("base64url")}`;
      tokens[label] = token;
      await tx(async (c) => {
        await c.query(
          `INSERT INTO v2_machine_keys(id,tenant_id,name,source_system,environment,kind,role,scopes,token_hash,expires_at,created_by) VALUES($1,$2,$3,'SIM','test',$4,$5,$6,$7,now()+interval '1 day',$8)`,
          [id, tenant, label, kind, keyRole, scopes, tokenHash(token), actor],
        );
        await c.query("INSERT INTO v2_machine_warehouses(tenant_id,key_id,warehouse_id) VALUES($1,$2,$3)", [
          tenant,
          id,
          warehouse,
        ]);
      });
    }
    const bridge = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const post = request.method === "POST";
      if (path === "/api/v2/integration/events") return post ? eventPost(request) : eventGet(request);
      if (path === "/api/v2/integration/process") return processPost(request);
      if (path === "/api/v2/integration/connection") return connectionGet(request);
      if (path === "/api/v2/workflow") return post ? workflowPost(request) : workflowGet(request);
      if (path === "/api/v2/workflow/ledger") return ledgerGet(request);
      throw Error("Unexpected simulator API " + path);
    };
    const timings: unknown[] = [];
    for (const scenario of [
      "partial",
      "cycle",
      "damage",
      "returns",
      "revision",
      "overage",
      "overage_reject",
      "count",
      "wrongscan",
      "cancel",
      "concurrent",
      "receiving_load",
    ]) {
      const ids = {
        receiving_id: randomUUID(),
        storage_id: randomUUID(),
        staging_id: randomUUID(),
        hold_id: randomUUID(),
      };
      await tx(async (c) => {
        for (const [name, id] of Object.entries(ids))
          await c.query("INSERT INTO locations(id,tenant_id,warehouse_id,code,name,kind) VALUES($1,$2,$3,$4,$4,$5)", [
            id,
            tenant,
            warehouse,
            scenario + "-" + name,
            { receiving_id: "RECEIVING", storage_id: "STORAGE", staging_id: "STAGING", hold_id: "HOLD" }[name],
          ]);
      });
      const sku = randomUUID();
      await tx((c) => c.query("INSERT INTO items(id,tenant_id,code,name) VALUES($1,$2,$3,$3)", [sku, tenant, sku]));
      const store = openStore(":memory:");
      const runner = createRunner(
        store,
        {
          url: "http://localhost",
          companyId: tenant,
          sourceKey: secret,
          processKey: tokens.process,
          workerKey: tokens.worker,
          approverKey: tokens.approver,
        },
        bridge,
      );
      const run = await runner.create({
        scenario,
        mode: "auto",
        warehouse_id: warehouse,
        item_id: sku,
        ...ids,
        supplier_id: partner,
        customer_id: partner,
        destination_id: destination,
        expected_at: expectedAt,
        due_at: expectedAt,
        seed: 20261020,
        delay_ms: 100,
        worker_interval_ms: 0,
        event_delay_ms: 0,
        event_count: 35,
        quantity_min: 1,
        quantity_max: 3,
        duplicate: true,
        lose_response: true,
      });
      await runner.resume(run.id);
      const began = Date.now(),
        deadline = began + 120000;
      let ticks = 0,
        tickTime = 0,
        sleepTime = 0;
      while (Date.now() < deadline && store.run(run.id).status === "running") {
        const started = Date.now();
        await runner.tick(run.id);
        ticks++;
        tickTime += Date.now() - started;
        const sleep = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 20));
        sleepTime += Date.now() - sleep;
      }
      const outcome = store.run(run.id),
        ops = store.operations(run.id),
        calls = (store.observations(run.id) as Array<{ kind: string; details: { latency_ms: number } }>).filter(
          (x) => x.kind === "api_call",
        );
      const timing = {
        scenario,
        elapsed_ms: Date.now() - began,
        ticks,
        tick_ms: tickTime,
        sleep_ms: sleepTime,
        api_ms: calls.reduce((n: number, x: { details: { latency_ms: number } }) => n + x.details.latency_ms, 0),
        total_operations: ops.length,
        confirmed: ops.filter((x: { status: string }) => ["done", "expected_rejected"].includes(x.status)).length,
        next: ops.find((x: { status: string }) => !["done", "expected_rejected"].includes(x.status))?.label,
      };
      timings.push(timing);
      mkdirSync("artifacts", { recursive: true });
      writeFileSync(
        "artifacts/v2-integration-fixture-timing.json",
        JSON.stringify(
          {
            generated_at: new Date().toISOString(),
            purpose: "finite fixture timing only; performance thresholds unchanged",
            timings,
          },
          null,
          2,
        ),
      );
      console.info("simulator finite-fixture timing", JSON.stringify(timing));
      expect({
        scenario,
        status: outcome.status,
        errors: store
          .operations(run.id)
          .filter((x: { error: unknown }) => x.error)
          .map((x: { label: string; error: unknown }) => ({ label: x.label, error: x.error })),
      }).toMatchObject({ scenario, status: "finished", errors: [] });
      expect(outcome.report).toMatchObject({ verdict: "passed", differences: [], unfinished: [] });
      if (scenario === "damage") expect(outcome.report.expected.totals).toEqual({ S: 0, R: 0, P: 0, Q: 0, B: 2 });
      if (scenario === "returns") expect(outcome.report.expected.totals).toEqual({ S: 3, R: 0, P: 5, Q: 0, B: 0 });
      if (scenario === "receiving_load") expect(outcome.report.boundary.ledger_rows).toBe(105);
      store.close();
    }
  }, 180000);
});
