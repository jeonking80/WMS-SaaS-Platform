import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hashPassword } from "better-auth/crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import pg from "pg";

const origin = "http://127.0.0.1:3100",
  headers = { origin };

test("승인 과납의 후속 품질 보류는 재승인 없이 정상화하고 퇴사한 승인자·담당자·마감자 이름을 보존한다", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(30_000);
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error("MIGRATION_DATABASE_URL is required.");
  const target = new URL(connectionString);
  if (!["127.0.0.1", "localhost"].includes(target.hostname) || !["/wms_lite", "/wms_test"].includes(target.pathname))
    throw new Error("Overage history fixtures require an isolated local database.");
  const pool = new pg.Pool({ connectionString, max: 1 }),
    tenant = randomUUID(),
    first = randomUUID(),
    second = randomUUID(),
    worker = randomUUID(),
    prefix = `HISTORY-${randomUUID().slice(0, 8)}`.toUpperCase(),
    firstEmail = `history-a-${randomUUID()}@example.test`,
    secondEmail = `history-b-${randomUUID()}@example.test`,
    workerEmail = `history-worker-${randomUUID()}@example.test`,
    password = `History-${randomUUID()}-9!`,
    secondName = `${prefix} 퇴사 승인 담당자`;
  const reviewerContext = await browser.newContext(),
    reviewer = await reviewerContext.newPage();
  reviewer.setDefaultTimeout(30_000);
  async function login(request: APIRequestContext, email: string) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await request.post(`${origin}/api/auth/sign-in/email`, { headers, data: { email, password } });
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
    const hashed = await hashPassword(password),
      setup = await pool.connect();
    try {
      await setup.query("BEGIN");
      await setup.query("INSERT INTO tenants(id,name,is_test) VALUES($1,$2,true)", [
        tenant,
        `${prefix} 과납·역사 표시 시험 회사`,
      ]);
      for (const [id, email, name, role] of [
        [first, firstEmail, `${prefix} 현재 관리자`, "admin"],
        [second, secondEmail, secondName, "admin"],
        [worker, workerEmail, `${prefix} 작업자`, "worker"],
      ]) {
        await setup.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, name, email]);
        await setup.query(
          'INSERT INTO account(id,"accountId","providerId","userId",password) VALUES($1,$2,\'credential\',$2,$3)',
          [randomUUID(), id, hashed],
        );
        await setup.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3)", [tenant, id, role]);
      }
      await setup.query("COMMIT");
    } catch (error) {
      await setup.query("ROLLBACK");
      throw error;
    } finally {
      setup.release();
    }
    await login(page.request, firstEmail);
    const warehouseResponse = await page.request.post("/api/warehouses", {
      headers,
      data: { code: prefix, name: prefix },
    });
    expect(warehouseResponse.status()).toBe(201);
    const warehouse = (await warehouseResponse.json()).warehouse.id as string;
    expect(
      (
        await page.request.patch(`/api/v2/identity/users/${second}`, { headers, data: { warehouseIds: [warehouse] } })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.patch(`/api/v2/identity/users/${worker}`, { headers, data: { warehouseIds: [warehouse] } })
      ).status(),
    ).toBe(200);
    await login(reviewer.request, secondEmail);
    async function master(kind: string, data: unknown) {
      const response = await page.request.post(`/api/v2/masters/${kind}?warehouse_id=${warehouse}`, { headers, data });
      expect(response.status()).toBe(201);
      return (await response.json()).row.id as string;
    }
    const item = await master("items", { code: `${prefix}-SKU`, name: `${prefix} 품목` }),
      receiving = await master("locations", { code: `${prefix}-RCV`, name: "과납 검수 위치", kind: "RECEIVING" }),
      hold = await master("locations", { code: `${prefix}-HOLD`, name: "과납 보류 위치", kind: "HOLD" }),
      storage = await master("locations", { code: `${prefix}-STO`, name: "정상 보관 위치", kind: "STORAGE" }),
      partner = await master("partners", {
        code: `${prefix}-PARTNER`,
        name: "과납 시험 거래처",
        supplier: true,
        customer: true,
      }),
      destination = await master("destinations", {
        partner_id: partner,
        name: `${prefix} 배송지`,
        recipient_name: prefix,
        address_line1: "서울특별시 종로구 세종대로 1",
      });
    async function command(command: string, payload: Record<string, unknown>, request = page.request) {
      const physical = [
        "receipt.receive",
        "receipt.inspect",
        "receipt.putaway",
        "stock.hold",
        "stock.inspect",
        "stock.putaway",
      ];
      const verified = physical.includes(command)
        ? {
            ...payload,
            manual_entry_reason: "실물 수량과 위치를 직접 대조한 시험 실적",
            lines: (payload.lines as Record<string, unknown>[]).map((line) => ({ ...line, input_mode: "search" })),
          }
        : payload;
      const response = await request.post(`${origin}/api/v2/workflow`, {
        headers,
        data: { warehouse_id: warehouse, request_id: randomUUID(), command, payload: verified },
      });
      expect(response.status(), await response.text()).toBe(200);
      return await response.json();
    }
    const created = await command("receipt.create", {
      external_id: `${prefix}-IN`,
      supplier_id: partner,
      expected_at: "2027-01-21T09:00:00.000Z",
      lines: [{ item_id: item, quantity: 1 }],
    });
    const receipt = created.snapshot.receipts[0];
    const received = await command("receipt.receive", {
      receipt_id: receipt.id,
      receiving_id: randomUUID(),
      reason: "예정 1개에 실물 2개 도착을 대조",
      lines: [{ line_id: receipt.lines[0].id, quantity: 2, location_id: receiving, hold_location_id: hold }],
    });
    const ordinary = received.snapshot.receipts[0].lots.find((lot: { overage: boolean }) => !lot.overage),
      excess = received.snapshot.receipts[0].lots.find((lot: { overage: boolean }) => lot.overage);
    expect(excess).toMatchObject({ quantity: 1, hold: 1 });
    await command("receipt.inspect", {
      receipt_id: receipt.id,
      lines: [{ lot_id: ordinary.id, quantity: 1, outcome: "normal" }],
    });
    await command("receipt.putaway", {
      receipt_id: receipt.id,
      lines: [{ lot_id: ordinary.id, quantity: 1, location_id: storage }],
    });
    await command("overage.request", { lot_id: excess.id, quantity: 1, reason: "최초 과납 1개 인수 검토 요청" });

    async function submitShift(assignee: string) {
      const form = page
        .locator("form")
        .filter({ has: page.getByRole("button", { name: "기준 시각 마감·인계 보고서 생성", exact: true }) });
      for (const select of await form.getByRole("combobox").all()) await select.selectOption(assignee);
      for (const reason of await form.getByLabel("남은 작업·사유", { exact: true }).all())
        await reason.fill("화면에서 남은 실물과 다음 담당자 확인");
      await form.getByRole("checkbox", { name: /미확인 요청 결과를 해소하고 실물과 미처리 잔량/ }).check();
      const response = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/v2/workflow" &&
          response.request().method() === "POST" &&
          response.request().postDataJSON().command === "shift.close",
      );
      await form.getByRole("button", { name: "기준 시각 마감·인계 보고서 생성", exact: true }).click();
      const completed = await response;
      expect(completed.status(), await completed.text()).toBe(200);
      return (await completed.json()).snapshot;
    }
    await test.step("승인 인계 후보는 요청자와 작업자를 제외하고 실제 승인권자에게 저장한다", async () => {
      await page.goto(`/dashboard/v2?warehouse_id=${warehouse}&tab=shift`);
      const choices = page.getByRole("combobox", { name: "승인 대기 1 다음 담당자", exact: true });
      await expect(choices.locator(`option[value="${first}"]`)).toHaveCount(0);
      await expect(choices.locator(`option[value="${worker}"]`)).toHaveCount(0);
      await expect(choices.locator(`option[value="${second}"]`)).toHaveCount(1);
      const before = (await (await page.request.get(`/api/v2/workflow?warehouse_id=${warehouse}`)).json()).snapshot;
      const pending = before.approvals.find((approval: { status: string }) => approval.status === "pending");
      const rejected = await page.request.post("/api/v2/workflow", {
        headers,
        data: {
          warehouse_id: warehouse,
          request_id: randomUUID(),
          command: "shift.close",
          payload: {
            unconfirmed_request_ids: [],
            handover: [
              { object_type: "receipt", object_id: receipt.id, assignee_id: second, reason: "Remaining receipt" },
              { object_type: "approval", object_id: pending.id, assignee_id: worker, reason: "Worker cannot approve" },
            ],
          },
        },
      });
      expect(rejected.status()).toBe(409);
      expect((await rejected.json()).error).toBe("ASSIGNEE_UNAVAILABLE");
      const after = await submitShift(second);
      expect(after.tasks.findLast((task: { object_id: string }) => task.object_id === pending.id)).toMatchObject({
        object_type: "approval",
        assignee_id: second,
      });
      expect(after.stock).toEqual(before.stock);
      expect(after.approvals.find((approval: { id: string }) => approval.id === pending.id).status).toBe("pending");
    });
    await reviewer.goto(`${origin}/dashboard/v2?warehouse_id=${warehouse}&tab=audit`);
    await reviewer.getByRole("button", { name: "승인", exact: true }).click();
    await reviewer
      .getByLabel("승인·반려 사유", { exact: true })
      .fill("다른 책임자가 최초 과납 실물을 확인하고 인수 승인");
    const approval = reviewer.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/v2/workflow" && response.request().method() === "POST",
    );
    await reviewer.getByRole("button", { name: "검토 후 승인", exact: true }).click();
    expect((await approval).status()).toBe(200);
    async function action(
      subject: Page,
      title: string,
      commandName: string,
      options: { location?: string; outcome?: string } = {},
    ) {
      const form = subject.locator("form").filter({ has: subject.getByRole("heading", { name: title, exact: true }) });
      await form.getByRole("checkbox", { name: "스캔 실패 · 검색 선택으로 실물 대조", exact: true }).check();
      await form.getByRole("spinbutton").fill("1");
      if (options.location)
        await form
          .getByRole("combobox", { name: "처리 도착 위치 · 우선순위 추천순", exact: true })
          .selectOption(options.location);
      if (options.outcome)
        await form.getByRole("combobox", { name: "실물 판정", exact: true }).selectOption(options.outcome);
      await form.getByLabel("검색 대체 사유 (필수)", { exact: true }).fill(`${title} 실물·위치 직접 대조`);
      await form.getByRole("checkbox", { name: /선택한 1명세 · 1 EA와 실물/ }).check();
      const response = subject.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/v2/workflow" &&
          response.request().method() === "POST" &&
          response.request().postDataJSON().command === commandName,
      );
      await form.getByRole("button", { name: `${title} 확정`, exact: true }).click();
      expect((await response).status()).toBe(200);
    }
    await test.step("최초 승인·해제 뒤 품질 재보류와 과거 수량 복원 안내를 구분한다", async () => {
      await page.goto(`/dashboard/v2?warehouse_id=${warehouse}&tab=receipts&object_id=${receipt.id}`);
      await page.getByRole("button", { name: "과납·잔량·보류", exact: true }).click();
      await action(page, "승인 과납 실물 확인·보류 해제", "hold.release", { location: receiving });
      await expect(page.getByRole("heading", { name: "검수 판정", exact: true })).toBeVisible();
      await action(page, "검수 판정", "receipt.inspect", { outcome: "hold" });
      // Reproduce an older mutable aggregate with repeated overage counters. All
      // real receipt/approval/release/inspection performances remain immutable.
      const legacy = await pool.connect();
      try {
        await legacy.query("BEGIN");
        await legacy.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
        const saved = (
          await legacy.query("SELECT state FROM v2_workflow_state WHERE tenant_id=$1 AND warehouse_id=$2 FOR UPDATE", [
            tenant,
            warehouse,
          ])
        ).rows[0].state;
        const lot = saved.receipts[0].lots.find((candidate: { id: string }) => candidate.id === excess.id);
        delete lot.quality_hold;
        lot.approved = 2;
        lot.released = 2;
        await legacy.query("UPDATE v2_workflow_state SET state=$3::jsonb WHERE tenant_id=$1 AND warehouse_id=$2", [
          tenant,
          warehouse,
          JSON.stringify(saved),
        ]);
        await legacy.query("COMMIT");
      } catch (error) {
        await legacy.query("ROLLBACK");
        throw error;
      } finally {
        legacy.release();
      }
      await page.reload();
      await page.getByRole("button", { name: "과납·잔량·보류", exact: true }).click();
      await expect(page.getByRole("heading", { name: "과납 이력 수량 복원 안내", exact: true })).toBeVisible();
      await expect(page.getByText(/이전 인수 승인 2 EA → 확인된 인수 1 EA/)).toBeVisible();
      await expect(page.getByText(/이전 해제 2 EA → 확인된 원과납 해제 1 EA/)).toBeVisible();
      await expect(page.getByRole("button", { name: "다른 책임자에게 과납 인수 승인 요청", exact: true })).toHaveCount(
        0,
      );
    });
    await test.step("후속 품질 보류는 인수 승인을 반복하지 않고 검수·적치로 이어진다", async () => {
      await action(page, "후속 품질 보류 실물 확인·보류 해제", "hold.release", { location: receiving });
      await expect(page.getByRole("heading", { name: "검수 판정", exact: true })).toBeVisible();
      await action(page, "검수 판정", "receipt.inspect", { outcome: "normal" });
      await expect(page.getByRole("heading", { name: "정상분 적치", exact: true })).toBeVisible();
      await action(page, "정상분 적치", "receipt.putaway", { location: storage });
      const snapshot = (await (await page.request.get(`/api/v2/workflow?warehouse_id=${warehouse}`)).json()).snapshot;
      const lot = snapshot.receipts[0].lots.find((candidate: { id: string }) => candidate.id === excess.id);
      expect(lot).toMatchObject({
        approved: 1,
        released: 1,
        quality_hold: 0,
        hold: 0,
        pending: 0,
        normal: 0,
        putaway: 1,
      });
      expect(snapshot.approvals).toHaveLength(1);
      expect(snapshot.stock.reduce((sum: number, row: { H: number }) => sum + row.H, 0)).toBe(2);
      expect(snapshot.stock.reduce((sum: number, row: { S: number }) => sum + row.S, 0)).toBe(2);
      expect(snapshot.reconciliation.ok).toBe(true);
    });

    await test.step("일반 보류의 검수·적치 잔량을 배정하고 교대 후에도 실제 담당자를 보존한다", async () => {
      const held = await command("stock.hold", {
        reason: "정상 재고 두 개 품질 재확인",
        lines: [{ item_id: item, from_location_id: storage, location_id: hold, quantity: 2 }],
      });
      const lot = held.snapshot.holds[0];
      const released = await page.request.post("/api/v2/workflow", {
        headers,
        data: {
          warehouse_id: warehouse,
          request_id: randomUUID(),
          command: "hold.release",
          payload: {
            lot_id: lot.id,
            quantity: 2,
            location_id: receiving,
            reason: "두 개 재검수",
            input_mode: "search",
            manual_entry_reason: "실물과 재검수 위치 확인",
          },
        },
      });
      expect(released.status(), await released.text()).toBe(200);
      await command("stock.inspect", { lines: [{ lot_id: lot.id, quantity: 1, outcome: "normal" }] });
      await page.goto(`/dashboard/v2?warehouse_id=${warehouse}&tab=inventory`);
      await page.getByRole("button", { name: "이동·보충·보류", exact: true }).click();
      const card = page.locator("div.v2-card").filter({
        has: page.getByRole("heading", { name: `일반 보류 후속 · ${prefix}-SKU · ${prefix} 품목`, exact: true }),
      });
      await expect(
        card.getByText("보류 0 · 검수 대기 1 · 적치 대기 1 EA. 완료 전까지 담당자와 사유를 인계합니다.", {
          exact: true,
        }),
      ).toBeVisible();
      const assignment = card.locator("form");
      await assignment.getByRole("combobox", { name: "다음 담당자", exact: true }).selectOption(second);
      await assignment
        .getByLabel("인계 사유 · 다음 작업", { exact: true })
        .fill("검수 1개와 적치 1개 다음 책임자 확인");
      const assigned = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/v2/workflow" &&
          response.request().method() === "POST" &&
          response.request().postDataJSON().command === "task.assign",
      );
      await assignment.getByRole("button", { name: "잔량 인계·작업 배정", exact: true }).click();
      expect((await assigned).status()).toBe(200);
      await expect(card.getByText(new RegExp(`현재 담당 사람 · ${secondName}`))).toBeVisible();
      await page.getByRole("tab", { name: "교대·마감", exact: true }).click();
      const next = page.getByRole("combobox", {
        name: `일반 보류 후속 1 · ${prefix}-SKU · ${prefix} 품목 다음 담당자`,
        exact: true,
      });
      await expect(next.locator(`option[value="${worker}"]`)).toHaveCount(1);
      const row = page.locator("div.v2-card").filter({ has: next });
      await expect(row.getByText(new RegExp(`현재 담당 사람 · ${secondName}`))).toBeVisible();
      const before = (await (await page.request.get(`/api/v2/workflow?warehouse_id=${warehouse}`)).json()).snapshot;
      const after = await submitShift(worker);
      expect(after.stock).toEqual(before.stock);
      expect(after.holds.find((candidate: { id: string }) => candidate.id === lot.id)).toMatchObject({
        pending: 1,
        normal: 1,
      });
      expect(after.tasks.findLast((task: { object_id: string }) => task.object_id === lot.id)).toMatchObject({
        object_type: "hold",
        assignee_id: worker,
      });
      await page.getByRole("tab", { name: "재고", exact: true }).click();
      await page.getByRole("button", { name: "이동·보충·보류", exact: true }).click();
      await expect(card.getByText(new RegExp(`현재 담당 사람 · ${prefix} 작업자`))).toBeVisible();
      // Finish only this temporary physical fixture; the existing history journey remains unchanged.
      await command("stock.putaway", { lines: [{ lot_id: lot.id, quantity: 1, location_id: storage }] });
      await command("stock.inspect", { lines: [{ lot_id: lot.id, quantity: 1, outcome: "normal" }] });
      await command("stock.putaway", { lines: [{ lot_id: lot.id, quantity: 1, location_id: storage }] });
    });
    const orderCreated = await command("order.create", {
      external_id: `${prefix}-OUT`,
      delivery: { partner_id: partner, delivery_destination_id: destination },
      due_at: "2027-01-22T09:00:00.000Z",
      lines: [{ item_id: item, quantity: 1 }],
    });
    const order = orderCreated.snapshot.orders[0];
    await command("task.assign", {
      object_type: "order",
      object_id: order.id,
      assignee_id: second,
      reason: "퇴사 전 실제 잔량 담당 배정",
      unconfirmed_request_ids: [],
    });
    await command(
      "shift.close",
      {
        handover: [{ object_type: "order", object_id: order.id, assignee_id: second, reason: "역사 담당자 보존" }],
        unconfirmed_request_ids: [],
      },
      reviewer.request,
    );
    expect(
      (
        await page.request.patch(`/api/v2/identity/users/${second}`, { headers, data: { status: "departed" } })
      ).status(),
    ).toBe(200);
    await test.step("퇴사 계정을 배정 후보에서 제외하고 과거 승인·담당·마감 표시는 보존한다", async () => {
      await page.goto(`/dashboard/v2?warehouse_id=${warehouse}&tab=queue`);
      const queued = page.getByRole("button", { name: new RegExp(`${prefix}-OUT.*${secondName}`) });
      await expect(queued).toBeVisible();
      await queued.click();
      await expect(page.getByText(new RegExp(`현재 담당 사람 · ${secondName}`))).toBeVisible();
      await expect(
        page
          .getByRole("combobox", { name: "다음 담당자", exact: true })
          .getByRole("option", { name: new RegExp(secondName) }),
      ).toHaveCount(0);
      await page.getByRole("tab", { name: "실사·승인", exact: true }).click();
      await page.getByRole("button", { name: "승인", exact: true }).click();
      await expect(page.getByText(new RegExp(`처리자 ${secondName}`))).toBeVisible();
      await page.getByRole("tab", { name: "교대·마감", exact: true }).click();
      await expect(page.getByText(new RegExp(`마감자 ${secondName}`))).toBeVisible();
      await expect(
        page
          .getByRole("combobox", { name: `${prefix}-OUT 다음 담당자`, exact: true })
          .getByRole("option", { name: new RegExp(secondName) }),
      ).toHaveCount(0);
      const ready = page.waitForEvent("download");
      await page.getByRole("button", { name: "보고서 CSV", exact: true }).last().click();
      const file = await ready,
        csv = await readFile((await file.path())!, "utf8");
      expect(csv).toContain(`"마감자","${secondName}"`);
      expect(csv).toContain(`"order","${secondName}","역사 담당자 보존"`);
    });
  } finally {
    await reviewerContext.close();
    await pool.end();
  }
});
