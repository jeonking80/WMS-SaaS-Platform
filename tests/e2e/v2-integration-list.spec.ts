import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";

const origin = "http://127.0.0.1:3100",
  headers = { origin };

test("최초 100건 뒤 격리 사건을 홈·서버 상태검색·외부번호검색·다음 페이지에서 찾아 원래 사건으로 재처리한다", async ({
  page,
}) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(30_000);
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error("MIGRATION_DATABASE_URL is required for the isolated lookup fixture.");
  const database = new URL(connectionString);
  if (
    !["127.0.0.1", "localhost"].includes(database.hostname) ||
    !["/wms_lite", "/wms_test"].includes(database.pathname)
  )
    throw new Error("Integration list fixtures require an isolated local database.");
  const pool = new pg.Pool({ connectionString, max: 1 }),
    tenant = randomUUID(),
    user = randomUUID(),
    code = `LIST-UI-${randomUUID().slice(0, 8)}`.toUpperCase(),
    email = `list-${randomUUID()}@example.test`,
    password = `List-${randomUUID()}-9!`;
  const source = `${code}-SOURCE`,
    lastExternal = `${code}-LAST-ERROR`,
    lastEvent = randomUUID();
  try {
    // This persistent, synthetic status distribution tests retrieval only. The 100
    // applied markers are not evidence of successful business work or load.
    const hashed = await hashPassword(password);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO tenants(id,name,is_test) VALUES($1,$2,true)", [
        tenant,
        `${code} 조회 전용 시험 회사`,
      ]);
      await client.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [
        user,
        `${code} 조회 관리자`,
        email,
      ]);
      await client.query(
        'INSERT INTO account(id,"accountId","providerId","userId",password) VALUES($1,$2,\'credential\',$2,$3)',
        [randomUUID(), user, hashed],
      );
      await client.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [tenant, user]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const login = await page.request.post("/api/auth/sign-in/email", { headers, data: { email, password } });
      if (login.status() !== 429 || attempt === 3) {
        expect(login.status()).toBe(200);
        break;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(1, Number(login.headers()["retry-after"] || 10)) * 1000 + 250),
      );
    }
    const warehouseResponse = await page.request.post("/api/warehouses", {
      headers,
      data: { code, name: `${code} 조회 전용 창고` },
    });
    expect(warehouseResponse.status()).toBe(201);
    const warehouse = (await warehouseResponse.json()).warehouse.id as string;
    const sessionResponse = await page.request.get("/api/v2/identity/context");
    expect(sessionResponse.status()).toBe(200);
    const environment = (await sessionResponse.json()).environment;
    const keyResponse = await page.request.post("/api/v2/identity/keys", {
      headers,
      data: {
        name: `${code} 조회 fixture`,
        sourceSystem: source,
        environment,
        kind: "integration",
        scopes: ["integration.receive", "integration.read"],
        warehouseIds: [warehouse],
      },
    });
    expect(keyResponse.status()).toBe(201);
    const keyId = (await keyResponse.json()).keyId as string;
    expect(keyId).toBeTruthy();
    const setup = await pool.connect();
    try {
      await setup.query("BEGIN");
      await setup.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      for (let index = 0; index < 101; index++) {
        const quarantined = index === 100;
        await setup.query(
          `INSERT INTO v2_integration_events(tenant_id,source_system,warehouse_id,actor_id,source_key_id,event_id,entity_kind,external_entity_id,revision,event_type,schema_version,occurred_at,correlation_id,request_hash,revision_hash,payload,status,reason,attempts,processed_at) VALUES($1,$2,$3,$4,$5,$6,'receipt',$7,1,'receipt.create','2.0',now(),$8,$9,$9,$10::jsonb,$11,$12,$13,now())`,
          [
            tenant,
            source,
            warehouse,
            `machine:${keyId}`,
            keyId,
            quarantined ? lastEvent : randomUUID(),
            quarantined ? lastExternal : `${code}-DONE-${String(index + 1).padStart(3, "0")}`,
            `${code}-LOOKUP-ONLY`,
            "0".repeat(64),
            JSON.stringify({ lookup_fixture: true }),
            quarantined ? "quarantined" : "applied",
            quarantined ? "LOOKUP_FIXTURE_QUARANTINE" : "LOOKUP_FIXTURE_APPLIED",
            quarantined ? 5 : 1,
          ],
        );
      }
      await setup.query("COMMIT");
    } catch (error) {
      await setup.query("ROLLBACK");
      throw error;
    } finally {
      setup.release();
    }
    await test.step("홈은 전체 오류를 집계해 101번째 사건을 바로 연다", async () => {
      await page.goto(`/dashboard/v2?warehouse_id=${warehouse}&tab=queue`);
      await expect(page.getByRole("heading", { name: "연계 오류·대기 · 1건", exact: true })).toBeVisible();
      await page.getByRole("link", { name: new RegExp(`${lastExternal} · 격리`) }).click();
      await expect(page).toHaveURL(new RegExp(`event_id=${lastEvent}`));
      await expect(page.getByRole("row").filter({ hasText: lastExternal })).toHaveCount(1);
      await expect(page.getByRole("button", { name: "원래 사건 재처리", exact: true })).toBeVisible();
    });
    await test.step("전체 집계와 cursor가 최초 100건 다음 사건을 보존한다", async () => {
      await page.getByRole("button", { name: "사건 전체 목록으로", exact: true }).click();
      await expect(page.getByText("반영 완료 100", { exact: true })).toBeVisible();
      await expect(page.getByText("격리 1", { exact: true })).toBeVisible();
      await expect(page.getByText("1페이지 · 이번 100건 / 선택 상태 전체 101건", { exact: true })).toBeVisible();
      await expect(page.getByRole("row").filter({ hasText: lastExternal })).toHaveCount(0);
      await page.getByRole("button", { name: "다음 사건", exact: true }).click();
      await expect(page.getByText("2페이지 · 이번 1건 / 선택 상태 전체 101건", { exact: true })).toBeVisible();
      await expect(page.getByRole("row").filter({ hasText: lastExternal })).toHaveCount(1);
      await expect(page.getByRole("button", { name: "다음 사건", exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "이전 사건", exact: true }).click();
      await expect(page.getByText("1페이지 · 이번 100건 / 선택 상태 전체 101건", { exact: true })).toBeVisible();
    });
    await test.step("상태와 원천·외부번호 검색은 페이지 밖 사건까지 서버에서 찾는다", async () => {
      const statusResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === "/api/v2/integration/events" && url.searchParams.get("status") === "quarantined";
      });
      await page.getByRole("combobox", { name: "사건 상태", exact: true }).selectOption("quarantined");
      expect((await statusResponse).status()).toBe(200);
      await expect(page.getByRole("row").filter({ hasText: lastExternal })).toHaveCount(1);
      await expect(page.getByText("1페이지 · 이번 1건 / 선택 상태 전체 1건", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "검색·상태 초기화", exact: true }).click();
      await expect(page.getByText("1페이지 · 이번 100건 / 선택 상태 전체 101건", { exact: true })).toBeVisible();
      await page.getByLabel("외부 업무번호 검색 (정확히)", { exact: true }).fill(lastExternal);
      await page.getByLabel("원천 시스템 검색 (정확히)", { exact: true }).fill(source);
      const searchResponse = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v2/integration/events" &&
          url.searchParams.get("external_id") === lastExternal &&
          url.searchParams.get("source_system") === source
        );
      });
      await page.getByRole("button", { name: "전체 사건에서 검색", exact: true }).click();
      expect((await searchResponse).status()).toBe(200);
      await expect(page.getByText("1페이지 · 이번 1건 / 선택 상태 전체 1건", { exact: true })).toBeVisible();
      await expect(page.getByRole("row").filter({ hasText: lastExternal })).toHaveCount(1);
      await expect(page.getByText("반영 완료 0", { exact: true })).toBeVisible();
    });
    await test.step("같은 사건 재처리는 새 사건이나 재고를 만들지 않는다", async () => {
      const before = await (
        await page.request.get(`/api/v2/integration/events?warehouse_id=${warehouse}&event_id=${lastEvent}`)
      ).json();
      const original = before.events[0];
      const retried = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v2/integration/events/${original.id}/retry` &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "원래 사건 재처리", exact: true }).click();
      expect((await retried).status()).toBe(200);
      await expect(page.getByRole("row").filter({ hasText: lastExternal })).toContainText("재처리 대기");
      const after = await (
        await page.request.get(`/api/v2/integration/events?warehouse_id=${warehouse}&event_id=${lastEvent}`)
      ).json();
      expect(after.events).toHaveLength(1);
      expect(after.events[0]).toMatchObject({
        id: original.id,
        event_id: lastEvent,
        sequence: original.sequence,
        status: "retry_wait",
        reason: "OPERATOR_RETRY",
      });
      const stock = await (await page.request.get(`/api/v2/workflow?warehouse_id=${warehouse}`)).json();
      expect(stock.snapshot.stock).toEqual([]);
      await page.goto(`/dashboard/v2?warehouse_id=${warehouse}&tab=queue`);
      await expect(page.getByRole("heading", { name: "연계 오류·대기 · 1건", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: new RegExp(`${lastExternal} · 재처리 대기`) })).toBeVisible();
    });
  } finally {
    await pool.end();
  }
});
