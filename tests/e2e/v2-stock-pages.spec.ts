import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hashPassword } from "better-auth/crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import pg from "pg";
import { emptyState } from "../../src/server/v2/workflow/types";

const origin = "http://127.0.0.1:3100",
  headers = { origin };
type Position = {
  item_id: string;
  location_id: string;
  H: number;
  S: number;
  A: number;
  R: number;
  P: number;
  Q: number;
  B: number;
};

test("재고 1600행의 16페이지를 빠짐없이 조회하고 전체 합계·필터·CSV·추적과 모바일 스크롤을 보존한다", async ({
  page,
}) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(30_000);
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error("MIGRATION_DATABASE_URL is required.");
  const target = new URL(connectionString);
  if (!["127.0.0.1", "localhost"].includes(target.hostname) || !["/wms_lite", "/wms_test"].includes(target.pathname))
    throw new Error("Stock page fixtures require an isolated local database.");
  const pool = new pg.Pool({ connectionString, max: 1 }),
    tenant = randomUUID(),
    user = randomUUID(),
    prefix = `PAGE-UI-${randomUUID().slice(0, 8)}`.toUpperCase(),
    email = `pages-${randomUUID()}@example.test`,
    password = `Pages-${randomUUID()}-9!`;
  const items = Array.from({ length: 100 }, (_, index) => ({
    id: randomUUID(),
    code: `${prefix}-SKU-${String(index + 1).padStart(3, "0")}`,
    name: index === 99 ? `${prefix} ${"긴이름".repeat(20)} 끝` : `${prefix} 품목 ${index + 1}`,
  }));
  const locations = Array.from({ length: 16 }, (_, index) => ({
    id: randomUUID(),
    code: `${prefix}-LOC-${String(index + 1).padStart(2, "0")}`,
    name: `${prefix} 보관 위치 ${index + 1}`,
    priority: index + 1,
  }));
  const positionKey = (row: { item_id: string; location_id: string }) => `${row.item_id}:${row.location_id}`;
  async function signIn(request: APIRequestContext) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await request.post("/api/auth/sign-in/email", { headers, data: { email, password } });
      if (response.status() !== 429 || attempt === 3) {
        expect(response.status()).toBe(200);
        return;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(1, Number(response.headers()["retry-after"] || 10)) * 1000 + 250),
      );
    }
  }
  try {
    // An isolated opening/query fixture, not evidence of completed warehouse work
    // or a performance sample. Real HTTP APIs serve every assertion below.
    const hashed = await hashPassword(password),
      identity = await pool.connect();
    try {
      await identity.query("BEGIN");
      await identity.query("INSERT INTO tenants(id,name,is_test) VALUES($1,$2,true)", [
        tenant,
        `${prefix} 페이지 조회 시험 회사`,
      ]);
      await identity.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [
        user,
        `${prefix} 관리자`,
        email,
      ]);
      await identity.query(
        'INSERT INTO account(id,"accountId","providerId","userId",password) VALUES($1,$2,\'credential\',$2,$3)',
        [randomUUID(), user, hashed],
      );
      await identity.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [tenant, user]);
      await identity.query("COMMIT");
    } catch (error) {
      await identity.query("ROLLBACK");
      throw error;
    } finally {
      identity.release();
    }
    await signIn(page.request);
    async function createWarehouse(suffix: string) {
      const response = await page.request.post("/api/warehouses", {
        headers,
        data: { code: `${prefix}-${suffix}`, name: `${prefix} ${suffix}` },
      });
      expect(response.status()).toBe(201);
      return (await response.json()).warehouse.id as string;
    }
    const warehouse = await createWarehouse("MAIN"),
      emptyWarehouse = await createWarehouse("EMPTY"),
      zeroWarehouse = await createWarehouse("ZERO");
    const zeroLocations = [randomUUID(), randomUUID()],
      zeroOpening = [
        ...items.map((item) => ({ item_id: item.id, location_id: zeroLocations[0], S: 0, R: 0, P: 0, Q: 0, B: 0 })),
        { item_id: items[0].id, location_id: zeroLocations[1], S: 0, R: 0, P: 0, Q: 0, B: 0 },
      ];
    const opening = items.flatMap((item) =>
        locations.map((location) => ({ item_id: item.id, location_id: location.id, S: 10, R: 0, P: 0, Q: 0, B: 0 })),
      ),
      state = { ...emptyState(), version: 1, stock: opening, ledger_base: opening, ledger_count: opening.length },
      requestId = randomUUID();
    const setup = await pool.connect();
    try {
      await setup.query("BEGIN");
      await setup.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      await setup.query(
        "INSERT INTO items(id,tenant_id,code,name) SELECT id,$1,code,name FROM jsonb_to_recordset($2::jsonb) x(id uuid,code text,name text)",
        [tenant, JSON.stringify(items)],
      );
      await setup.query(
        "INSERT INTO locations(id,tenant_id,warehouse_id,code,name,kind,priority) SELECT id,$1,$2,code,name,'STORAGE',priority FROM jsonb_to_recordset($3::jsonb) x(id uuid,code text,name text,priority int)",
        [tenant, warehouse, JSON.stringify(locations)],
      );
      await setup.query(
        "INSERT INTO v2_workflow_state(tenant_id,warehouse_id,version,state) VALUES($1,$2,1,$3::jsonb)",
        [tenant, warehouse, JSON.stringify(state)],
      );
      await setup.query(
        "INSERT INTO v2_workflow_stock(tenant_id,warehouse_id,item_id,location_id,s) SELECT $1,$2,i.id,l.id,10 FROM items i CROSS JOIN locations l WHERE i.tenant_id=$1 AND l.tenant_id=$1 AND l.warehouse_id=$2",
        [tenant, warehouse],
      );
      await setup.query(
        "INSERT INTO v2_workflow_requests(tenant_id,warehouse_id,request_id,request_hash,command,actor_id,response) VALUES($1,$2,$3,repeat('0',64),'READ_PAGE_FIXTURE',$4,$5::jsonb)",
        [tenant, warehouse, requestId, user, JSON.stringify({ result: { fixture: true }, version: 1 })],
      );
      await setup.query(
        "INSERT INTO v2_workflow_ledger(id,tenant_id,warehouse_id,item_id,location_id,request_id,actor_id,command,bucket,delta,reason) SELECT gen_random_uuid(),$1,$2,item_id,location_id,$3,$4,'READ_PAGE_FIXTURE','S',10,'Isolated stock pagination lookup fixture' FROM v2_workflow_stock WHERE tenant_id=$1 AND warehouse_id=$2",
        [tenant, warehouse, requestId, user],
      );
      await setup.query("COMMIT");
    } catch (error) {
      await setup.query("ROLLBACK");
      throw error;
    } finally {
      setup.release();
    }
    const zeroSetup = await pool.connect();
    try {
      await zeroSetup.query("BEGIN");
      await zeroSetup.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      await zeroSetup.query(
        "INSERT INTO locations(id,tenant_id,warehouse_id,code,name,kind) SELECT id,$1,$2,$3||'-ZERO-'||n,'Empty lookup position '||n,'STORAGE' FROM unnest($4::uuid[]) WITH ORDINALITY x(id,n)",
        [tenant, zeroWarehouse, prefix, zeroLocations],
      );
      await zeroSetup.query("INSERT INTO v2_workflow_state(tenant_id,warehouse_id,state) VALUES($1,$2,$3::jsonb)", [
        tenant,
        zeroWarehouse,
        JSON.stringify({ ...emptyState(), stock: zeroOpening, ledger_base: zeroOpening }),
      ]);
      await zeroSetup.query(
        "INSERT INTO v2_workflow_stock(tenant_id,warehouse_id,item_id,location_id) SELECT $1,$2,item_id,location_id FROM jsonb_to_recordset($3::jsonb) x(item_id uuid,location_id uuid)",
        [tenant, zeroWarehouse, JSON.stringify(zeroOpening)],
      );
      await zeroSetup.query("COMMIT");
    } catch (error) {
      await zeroSetup.query("ROLLBACK");
      throw error;
    } finally {
      zeroSetup.release();
    }
    async function master(kind: string, data: unknown) {
      const response = await page.request.post(`/api/v2/masters/${kind}?warehouse_id=${warehouse}`, { headers, data });
      expect(response.status()).toBe(201);
      return (await response.json()).row.id as string;
    }
    const partner = await master("partners", {
        code: `${prefix}-PARTNER`,
        name: `${prefix} 고객`,
        supplier: false,
        customer: true,
      }),
      destination = await master("destinations", {
        partner_id: partner,
        name: `${prefix} 배송지`,
        recipient_name: prefix,
        address_line1: "서울특별시 종로구 세종대로 1",
      });
    async function command(command: string, payload: Record<string, unknown>) {
      const response = await page.request.post("/api/v2/workflow", {
        headers,
        data: { warehouse_id: warehouse, request_id: randomUUID(), command, payload },
      });
      expect(response.status(), await response.text()).toBe(200);
      return await response.json();
    }
    const selectedItem = items[99],
      selectedLocation = locations[15];
    const created = await command("order.create", {
      external_id: `${prefix}-ORDER`,
      delivery: { partner_id: partner, delivery_destination_id: destination },
      due_at: "2027-01-20T09:00:00.000Z",
      lines: [{ item_id: selectedItem.id, quantity: 1 }],
    });
    const order = created.snapshot.orders[0];
    await command("order.reserve", {
      order_id: order.id,
      partial: false,
      lines: [{ line_id: order.lines[0].id, quantity: 1, location_id: selectedLocation.id }],
    });
    const snapshotResponse = await page.request.get(`/api/v2/workflow?warehouse_id=${warehouse}`);
    expect(snapshotResponse.status()).toBe(200);
    const snapshot = (await snapshotResponse.json()).snapshot;
    expect(snapshot.reconciliation.ok).toBe(true);
    const positions = snapshot.stock as Position[];
    expect(positions).toHaveLength(1600);
    const expectedKeys = positions.map(positionKey).sort();
    expect(new Set(expectedKeys).size).toBe(1600);
    await page.goto(`/dashboard/v2?warehouse_id=${warehouse}&tab=inventory`);
    const table = page.getByRole("table", { name: "위치·품목별 재고 목록", exact: true }),
      pager = page.getByRole("navigation", { name: "재고 목록 페이지 이동", exact: true });
    await expect(table).toHaveAttribute("data-stock-total", "1600");
    await expect(table).toHaveAccessibleDescription(/전체 1,600행 · 현재 1–100행 · 1 \/ 16페이지/);
    const tableId = await table.getAttribute("id");
    expect(tableId).toBeTruthy();
    await expect(pager.getByRole("button", { name: "다음 재고 페이지", exact: true })).toHaveAttribute(
      "aria-controls",
      tableId!,
    );
    await expect(page.getByRole("combobox", { name: "재고 목록 페이지", exact: true })).toHaveAttribute(
      "aria-controls",
      tableId!,
    );
    await test.step("16페이지의 1600키 합집합에 누락과 중복이 없다", async () => {
      const seen: string[] = [];
      for (let index = 0; index < 16; index++) {
        await expect(table).toHaveAttribute("data-stock-page-index", String(index));
        await expect(table.locator("tbody tr")).toHaveCount(100);
        await expect(table.getByRole("button", { name: "연결 주문", exact: true })).toHaveCount(100);
        await expect(table.getByRole("button", { name: "원장 추적", exact: true })).toHaveCount(100);
        seen.push(
          ...(await table
            .locator("tbody tr")
            .evaluateAll((rows) =>
              rows.map((row) => `${(row as HTMLElement).dataset.itemId}:${(row as HTMLElement).dataset.locationId}`),
            )),
        );
        if (index < 15) await pager.getByRole("button", { name: "다음 재고 페이지", exact: true }).click();
      }
      expect(seen).toHaveLength(1600);
      expect(new Set(seen).size).toBe(1600);
      expect(seen.sort()).toEqual(expectedKeys);
      await expect(pager.getByRole("button", { name: "다음 재고 페이지", exact: true })).toBeDisabled();
      await expect(page.getByRole("combobox", { name: "재고 목록 페이지", exact: true }).locator("option")).toHaveCount(
        16,
      );
      for (const bucket of ["H", "S", "A", "R", "P", "Q", "B"] as const)
        await expect(page.locator(`[data-stock-metric="${bucket}"] strong`)).toHaveText(
          String(positions.reduce((sum, row) => sum + row[bucket], 0)),
        );
    });
    const itemIds = new Map(items.map((item) => [`${item.code} · ${item.name}`, item.id])),
      locationIds = new Map(locations.map((location) => [`${location.code} · ${location.name}`, location.id]));
    async function exportedKeys() {
      const ready = page.waitForEvent("download");
      await page.getByRole("button", { name: "현재 필터 재고 CSV", exact: true }).click();
      const download = await ready,
        csv = await readFile((await download.path())!, "utf8"),
        lines = csv.replace(/^\uFEFF/, "").split("\r\n");
      const keys = lines.slice(2).map((line) => {
        const cells = /^"([^"]*)","([^"]*)",/.exec(line);
        if (!cells) throw new Error("Unexpected fixture CSV row.");
        return `${itemIds.get(cells[1])}:${locationIds.get(cells[2])}`;
      });
      return { csv, keys };
    }
    await test.step("마지막 페이지에서도 CSV와 합계는 1600행 전체를 유지한다", async () => {
      const exported = await exportedKeys();
      expect(exported.csv).toContain('"총행수","1600"');
      expect(exported.keys.sort()).toEqual(expectedKeys);
      await page.getByRole("combobox", { name: "재고 목록 페이지", exact: true }).selectOption("0");
      await expect(table).toHaveAttribute("data-stock-page-index", "0");
      await expect(pager.getByRole("button", { name: "이전 재고 페이지", exact: true })).toBeDisabled();
      await page.getByRole("combobox", { name: "재고 목록 페이지", exact: true }).selectOption("15");
    });
    await test.step("페이지 밖 품목·위치 필터는 전체에 적용되고 첫 페이지로 돌아간다", async () => {
      await page.getByRole("combobox", { name: "재고 품목", exact: true }).selectOption(selectedItem.id);
      await expect(table).toHaveAttribute("data-stock-total", "16");
      await expect(table).toHaveAttribute("data-stock-page-index", "0");
      await expect(table.locator("tbody tr")).toHaveCount(16);
      await expect(page.locator('[data-stock-metric="H"] strong')).toHaveText("160");
      const filtered = await exportedKeys();
      expect(filtered.csv).toContain('"총행수","16"');
      expect(filtered.keys.sort()).toEqual(
        positions
          .filter((row) => row.item_id === selectedItem.id)
          .map(positionKey)
          .sort(),
      );
      await page.getByRole("combobox", { name: "재고 위치", exact: true }).selectOption(selectedLocation.id);
      await expect(table).toHaveAttribute("data-stock-total", "1");
      await expect(table.locator("tbody tr")).toHaveCount(1);
      await expect(page.locator('[data-stock-metric="A"] strong')).toHaveText("9");
    });
    await test.step("모바일에서 긴 이름을 보존하고 같은 행의 두 추적 경로가 작동한다", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const viewport = page.locator(".v2-table").filter({ has: table });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await viewport.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
      await expect(table.locator("tbody tr td").first()).toHaveText(`${selectedItem.code} · ${selectedItem.name}`);
      expect(
        await table
          .locator("tbody tr td")
          .first()
          .evaluate(
            (element) =>
              getComputedStyle(element).overflowWrap === "anywhere" && element.scrollWidth <= element.clientWidth + 1,
          ),
      ).toBe(true);
      await viewport.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      expect(await viewport.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
      await table.getByRole("button", { name: "연결 주문", exact: true }).click();
      const linked = page
        .locator("section")
        .filter({ has: page.getByRole("heading", { name: new RegExp(`${selectedLocation.code}.*연결 주문`) }) });
      await linked.getByRole("button", { name: new RegExp(`${prefix}-ORDER`) }).click();
      await expect(page.getByRole("heading", { name: `${prefix}-ORDER`, exact: true })).toBeVisible();
      await page.getByRole("tab", { name: "재고", exact: true }).click();
      await page.getByRole("combobox", { name: "재고 품목", exact: true }).selectOption(selectedItem.id);
      await page.getByRole("combobox", { name: "재고 위치", exact: true }).selectOption(selectedLocation.id);
      const ledgerReady = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/v2/workflow/ledger" &&
          url.searchParams.get("item_id") === selectedItem.id &&
          url.searchParams.get("location_id") === selectedLocation.id
        );
      });
      await table.getByRole("button", { name: "원장 추적", exact: true }).click();
      const ledgerResponse = await ledgerReady;
      expect(ledgerResponse.status()).toBe(200);
      const ledger = await ledgerResponse.json();
      expect(ledger.rows.length).toBeGreaterThan(0);
      expect(
        ledger.rows.every(
          (row: { item_id: string; location_id: string }) =>
            positionKey(row) === `${selectedItem.id}:${selectedLocation.id}`,
        ),
      ).toBe(true);
      await expect(page.getByRole("combobox", { name: "원장 품목 필터", exact: true })).toHaveValue(selectedItem.id);
      await expect(page.getByRole("combobox", { name: "원장 위치 필터", exact: true })).toHaveValue(
        selectedLocation.id,
      );
    });
    await test.step("창고 변경과 새로고침은 범위 밖 페이지를 남기지 않는다", async () => {
      // Only zero-quantity lookup placeholders without ledger/history are reduced.
      // No immutable business record or real stock is removed for this refresh case.
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByRole("combobox", { name: "현재 창고", exact: true }).selectOption(zeroWarehouse);
      await expect(table).toHaveAttribute("data-stock-total", "101");
      await page.getByRole("combobox", { name: "재고 목록 페이지", exact: true }).selectOption("1");
      await expect(table).toHaveAttribute("data-stock-page-index", "1");
      const shrink = await pool.connect();
      try {
        await shrink.query("BEGIN");
        await shrink.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
        await shrink.query(
          "DELETE FROM v2_workflow_stock WHERE tenant_id=$1 AND warehouse_id=$2 AND (item_id<>$3 OR location_id<>$4) AND s=0 AND r=0 AND p=0 AND q=0 AND b=0",
          [tenant, zeroWarehouse, items[0].id, zeroLocations[0]],
        );
        await shrink.query("UPDATE v2_workflow_state SET state=$3::jsonb WHERE tenant_id=$1 AND warehouse_id=$2", [
          tenant,
          zeroWarehouse,
          JSON.stringify({ ...emptyState(), stock: [zeroOpening[0]], ledger_base: [zeroOpening[0]] }),
        ]);
        await shrink.query("COMMIT");
      } catch (error) {
        await shrink.query("ROLLBACK");
        throw error;
      } finally {
        shrink.release();
      }
      await page.getByRole("button", { name: "새로고침", exact: true }).click();
      await expect(table).toHaveAttribute("data-stock-total", "1");
      await expect(table).toHaveAttribute("data-stock-page-index", "0");
      await expect(table.locator("tbody tr")).toHaveCount(1);
      await page.getByRole("combobox", { name: "현재 창고", exact: true }).selectOption(warehouse);
      await expect(table).toHaveAttribute("data-stock-total", "1600");
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByRole("button", { name: "재고 7지표", exact: true }).click();
      await page.getByRole("combobox", { name: "재고 품목", exact: true }).selectOption("");
      await page.getByRole("combobox", { name: "재고 위치", exact: true }).selectOption("");
      await expect(table).toHaveAttribute("data-stock-total", "1600");
      await page.getByRole("combobox", { name: "재고 목록 페이지", exact: true }).selectOption("15");
      await page.getByRole("combobox", { name: "현재 창고", exact: true }).selectOption(emptyWarehouse);
      await expect(table).toHaveAttribute("data-stock-total", "0");
      await expect(table).toHaveAttribute("data-stock-page-index", "0");
      await expect(table.locator("tbody tr")).toHaveCount(0);
      await expect(pager.getByRole("button", { name: "이전 재고 페이지", exact: true })).toBeDisabled();
      await expect(pager.getByRole("button", { name: "다음 재고 페이지", exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "새로고침", exact: true }).click();
      await expect(table).toHaveAttribute("data-stock-total", "0");
      await expect(table).toHaveAttribute("data-stock-page-index", "0");
    });
  } finally {
    await pool.end();
  }
});
