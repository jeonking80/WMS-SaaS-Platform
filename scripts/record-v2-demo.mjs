/**
 * Records a comprehensive, recruiter-ready 10-chapter portfolio walkthrough of WMS Lite v2:
 *   01/10 Modernized v2 landing page -> opt-in one-click demo login (no credentials typed)
 *   02/10 Control Tower KPIs, priority action alerts & read-only AI Assistant quick queries
 *   03/10 Hourly throughput charts, stockout forecasting (28d weighted) & 5-zone warehouse map
 *   04/10 Live Inbound workflow: Inspection verdict -> Storage putaway (Q -> S/A transition)
 *   05/10 Live Outbound full cycle: Reserve -> Pick -> Pack (with weight) -> Handover & Ship
 *   06/10 Overage hold & Separation of Duties (self-approval blocked on requester account)
 *   07/10 Blind Cycle Count (location lock & blind quantity audit)
 *   08/10 7-Bucket Inventory Reconciliation & Immutable Stock Ledger trace
 *   09/10 Operations Administration tour: Masters/CSV, External Integration, Shift Close, IAM/RBAC
 *   10/10 Multi-Tenant PostgreSQL FORCE RLS Isolation (switching to Tenant B)
 */
import { chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const origin = new URL(process.env.DEMO_ORIGIN ?? "http://localhost:3000").origin;
if (!["localhost", "127.0.0.1"].includes(new URL(origin).hostname)) {
  throw new Error("Demo recording requires a loopback origin (localhost / 127.0.0.1).");
}
const demoPassword = process.env.DEMO_PASSWORD;
if (!demoPassword) {
  throw new Error("DEMO_PASSWORD is required (run with --env-file-if-exists=.env.local).");
}

const outDir = resolve(process.env.DEMO_VIDEO_DIR ?? "docs/assets");
const rawDir = resolve("/tmp/wms-v2-demo-raw");
await mkdir(outDir, { recursive: true });
await mkdir(rawDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox"],
});

const headers = { origin };
const seedCtx = await browser.newContext({ baseURL: origin });
let recordCtx;

async function signInApi(context, email) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await context.request.post("/api/auth/sign-in/email", {
      headers,
      data: { email, password: demoPassword },
    });
    if (res.ok()) return;
    if (res.status() !== 429) throw new Error(`Sign-in failed (${email}): HTTP ${res.status()}`);
    const retryAfter = Number(res.headers()["retry-after"] ?? "10");
    await new Promise((r) => setTimeout(r, Math.max(1, retryAfter) * 1000 + 250));
  }
  throw new Error(`Sign-in rate limit persisted for ${email}`);
}

async function seedRichV2Warehouse() {
  await signInApi(seedCtx, "admin.a@example.test");
  const tag = randomUUID().slice(0, 4).toUpperCase();
  const whRes = await seedCtx.request.post("/api/warehouses", {
    headers,
    data: { code: `WH-DEMO-${tag}`, name: "인천 스마트 물류센터" },
  });
  if (whRes.status() !== 201) throw new Error(`Create warehouse failed: ${whRes.status()} ${await whRes.text()}`);
  const warehouseId = (await whRes.json()).warehouse.id;

  async function master(kind, data) {
    const res = await seedCtx.request.post(`/api/v2/masters/${kind}?warehouse_id=${warehouseId}`, {
      headers,
      data,
    });
    if (res.status() !== 201) throw new Error(`Create ${kind} failed: ${res.status()} ${await res.text()}`);
    return (await res.json()).row.id;
  }

  const bean = await master("items", { code: `BEAN-${tag}`, name: "스페셜티 원두 1kg" });
  const tumbler = await master("items", { code: `TUMB-${tag}`, name: "더블월 텀블러 500ml" });
  const box = await master("items", { code: `BOX-${tag}`, name: "에코 크라프트 박스 L" });

  const recv = await master("locations", { code: `RCV-${tag}`, name: "수령·검수대기", kind: "RECEIVING" });
  const storeA = await master("locations", { code: `STO-A-${tag}`, name: "정상보관 A-01", kind: "STORAGE" });
  const storeB = await master("locations", { code: `STO-B-${tag}`, name: "정상보관 A-02", kind: "STORAGE" });
  const stage = await master("locations", { code: `STG-${tag}`, name: "피킹·포장대기", kind: "STAGING" });
  await master("locations", { code: `SHP-${tag}`, name: "출하대기", kind: "SHIPPING" });
  const hold = await master("locations", { code: `HLD-${tag}`, name: "품질·과납보류", kind: "HOLD" });

  const partner = await master("partners", {
    code: `PTR-${tag}`,
    name: "한빛 유통",
    supplier: true,
    customer: true,
  });
  const destination = await master("destinations", {
    name: `서울 강남 물류허브 ${tag}`,
    recipient_name: "김민수",
    address_line1: "서울특별시 강남구 테헤란로 152",
    partner_id: partner,
  });

  async function run(command, payload) {
    const physical = [
      "receipt.receive",
      "receipt.inspect",
      "receipt.putaway",
      "order.pick",
      "package.create",
    ].includes(command);
    const body = physical
      ? {
          ...payload,
          manual_entry_reason: "시연 데이터 실물 대조",
          lines: payload.lines.map((line) => ({ ...line, input_mode: "search" })),
        }
      : payload;
    const res = await seedCtx.request.post("/api/v2/workflow", {
      headers,
      data: { warehouse_id: warehouseId, request_id: randomUUID(), command, payload: body },
    });
    if (res.status() !== 200) throw new Error(`${command} failed: ${res.status()} ${await res.text()}`);
    return res.json();
  }

  // 1) Initial inbound -> receive -> inspect -> putaway across two storage zones
  const rc1 = await run("receipt.create", {
    external_id: `IN-${tag}-001`,
    supplier_id: partner,
    expected_at: new Date(Date.now() - 4 * 3_600_000).toISOString(),
    lines: [
      { item_id: bean, quantity: 120 },
      { item_id: tumbler, quantity: 80 },
      { item_id: box, quantity: 60 },
    ],
  });
  const rc1Lines = rc1.snapshot.receipts.find((r) => r.id === rc1.result.id).lines;
  const rc1Recv = await run("receipt.receive", {
    receipt_id: rc1.result.id,
    receiving_id: randomUUID(),
    lines: rc1Lines.map((l) => ({ line_id: l.id, quantity: l.quantity, location_id: recv })),
  });
  const rc1Lots = rc1Recv.snapshot.receipts.find((r) => r.id === rc1.result.id).lots;
  await run("receipt.inspect", {
    receipt_id: rc1.result.id,
    lines: rc1Lots.map((lot) => ({ lot_id: lot.id, quantity: lot.quantity, outcome: "normal" })),
  });
  await run("receipt.putaway", {
    receipt_id: rc1.result.id,
    lines: [
      { lot_id: rc1Lots[0].id, quantity: rc1Lots[0].quantity, location_id: storeA },
      { lot_id: rc1Lots[1].id, quantity: rc1Lots[1].quantity, location_id: storeA },
      { lot_id: rc1Lots[2].id, quantity: rc1Lots[2].quantity, location_id: storeB },
    ],
  });

  // 2) Completed shipment so throughput charts & stockout forecast are populated
  const so1 = await run("order.create", {
    external_id: `SO-${tag}-101`,
    delivery: { partner_id: partner, delivery_destination_id: destination },
    due_at: new Date(Date.now() + 6 * 3_600_000).toISOString(),
    lines: [
      { item_id: bean, quantity: 96 },
      { item_id: tumbler, quantity: 42 },
    ],
  });
  const so1Res = await run("order.reserve", { order_id: so1.result.id, partial: false });
  const so1Obj = so1Res.snapshot.orders.find((o) => o.id === so1.result.id);
  const so1Pick = await run("order.pick", {
    order_id: so1.result.id,
    lines: so1Obj.reservations.map((r) => ({ reservation_id: r.id, quantity: r.quantity, location_id: stage })),
  });
  const so1PickedObj = so1Pick.snapshot.orders.find((o) => o.id === so1.result.id);
  const so1Pack = await run("package.create", {
    order_id: so1.result.id,
    lines: so1PickedObj.picks.map((p) => ({ pick_id: p.id, quantity: p.active })),
  });
  await run("shipment.create", {
    package_ids: [so1Pack.result.id],
    carrier: "한빛 로지스틱스",
    handover_by: "현장 출하 담당자",
  });

  // 3) In-progress inbound with 20 normal (pending inspect/putaway live!) + 4 overage (HOLD + self-approval blocked)
  const rc2 = await run("receipt.create", {
    external_id: `IN-${tag}-002`,
    supplier_id: partner,
    expected_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    lines: [{ item_id: box, quantity: 20 }],
  });
  const rc2Line = rc2.snapshot.receipts.find((r) => r.id === rc2.result.id).lines[0];
  const rc2Recv = await run("receipt.receive", {
    receipt_id: rc2.result.id,
    receiving_id: randomUUID(),
    reason: "공급처 추가 동봉 4 EA 도착",
    overage_location_id: hold,
    lines: [{ line_id: rc2Line.id, quantity: 24, location_id: recv }],
  });
  const overageLot = rc2Recv.snapshot.receipts
    .find((r) => r.id === rc2.result.id)
    .lots.find((l) => l.overage);
  await run("overage.request", {
    lot_id: overageLot.id,
    quantity: 4,
    reason: "거래처 확인 완료 — 정상 인수 요청",
  });

  // 4) Overdue order ready for full live Reserve -> Pick -> Pack -> Ship demo
  await run("order.create", {
    external_id: `SO-${tag}-URGENT`,
    delivery: { partner_id: partner, delivery_destination_id: destination },
    due_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    lines: [
      { item_id: bean, quantity: 12 },
      { item_id: tumbler, quantity: 10 },
    ],
  });

  return {
    warehouseId,
    storeB,
    stage,
    tag,
    urgentOrderExternal: `SO-${tag}-URGENT`,
    overageReceiptExternal: `IN-${tag}-002`,
  };
}

try {
  const fixture = await seedRichV2Warehouse();

  recordCtx = await browser.newContext({
    baseURL: origin,
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: rawDir, size: { width: 1440, height: 900 } },
  });
  recordCtx.setDefaultTimeout(25000);
  const page = await recordCtx.newPage();

  const TOTAL_STEPS = 10;

  async function showCaption(stepNum, tagLabel, title, detail, holdMs = 3800) {
    const stepText = `${String(stepNum).padStart(2, "0")} / ${String(TOTAL_STEPS).padStart(2, "0")}`;
    const pct = Math.round((stepNum / TOTAL_STEPS) * 100);
    await page.evaluate(
      ({ stepText, pct, tagLabel, title, detail }) => {
        let bar = document.getElementById("portfolio-demo-caption");
        if (!bar) {
          bar = document.createElement("div");
          bar.id = "portfolio-demo-caption";
          document.body.appendChild(bar);
        }
        bar.style.cssText =
          "pointer-events:none;position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:99999;" +
          "max-width:1220px;width:calc(100% - 40px);background:rgba(13,25,44,0.95);color:#f8fafc;" +
          "border-radius:14px;overflow:hidden;box-shadow:0 16px 36px rgba(2,6,23,0.42);" +
          "border:1px solid rgba(148,163,184,0.32);font-family:'Noto Sans CJK KR',sans-serif;";
        bar.innerHTML =
          `<div style="height:3px;width:100%;background:rgba(148,163,184,0.22);"><div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#3b82f6,#38bdf8);transition:width 0.3s ease;"></div></div>` +
          `<div style="padding:12px 20px 13px;display:flex;align-items:center;gap:14px;">` +
          `<div style="display:flex;flex-direction:column;align-items:center;gap:4px;flex-shrink:0;">` +
          `<span style="background:#2563eb;color:#fff;font-weight:800;font-size:12px;padding:3px 10px;border-radius:999px;letter-spacing:0.3px;">${stepText}</span>` +
          `<span style="color:#93c5fd;font-weight:700;font-size:11px;white-space:nowrap;">${tagLabel}</span>` +
          `</div>` +
          `<div style="width:1px;height:36px;background:rgba(148,163,184,0.25);flex-shrink:0;"></div>` +
          `<div style="min-width:0;flex:1;">` +
          `<div style="font-size:15.5px;font-weight:700;line-height:1.35;color:#ffffff;">${title}</div>` +
          `<div style="font-size:13px;color:#cbd5e1;line-height:1.45;margin-top:3px;">${detail}</div>` +
          `</div></div>`;
      },
      { stepText, pct, tagLabel, title, detail },
    );
    await page.waitForTimeout(holdMs);
  }

  async function smoothScroll(y, waitMs = 1200) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: "smooth" }), y);
    await page.waitForTimeout(waitMs);
  }

  /** Helper to complete an ActionEditor form cleanly on camera using manual search override + reason. */
  async function completeActionEditor({ locationId, weightGrams, reason, submitLabel }) {
    const form = page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: submitLabel, exact: true }) })
      .first();
    await expect(form).toBeVisible();
    await form.scrollIntoViewIfNeeded();
    await page.waitForTimeout(450);

    const manualBox = form.getByLabel("스캔 실패 · 검색 선택으로 실물 대조", { exact: true });
    if (await manualBox.count()) {
      await manualBox.check();
      await page.waitForTimeout(350);
    }

    const rowCheckboxes = form.locator("tbody input[type='checkbox']");
    const rowCount = await rowCheckboxes.count();
    for (let i = 0; i < rowCount; i += 1) {
      await rowCheckboxes.nth(i).check();
      await page.waitForTimeout(200);
    }

    if (locationId) {
      const destSelect = form.locator("select").first();
      await destSelect.selectOption(locationId);
      await page.waitForTimeout(350);
    }

    if (weightGrams !== undefined) {
      const weightInput = form.getByLabel("포장 무게 (g, 선택)", { exact: true });
      if (await weightInput.count()) {
        await weightInput.fill(String(weightGrams));
        await page.waitForTimeout(250);
      }
    }

    const reasonInput = form.locator("label").filter({ hasText: /사유|메모/ }).locator("input").first();
    if (await reasonInput.count()) {
      await reasonInput.fill(reason);
      await page.waitForTimeout(250);
    }

    const confirmBox = form.locator("label").filter({ hasText: "실물·위치를 대조했습니다" }).locator("input");
    await confirmBox.check();
    await page.waitForTimeout(350);

    const submitBtn = form.getByRole("button", { name: submitLabel, exact: true });
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();
    await expect(page.locator(".v2-success")).toBeVisible();
    await page.waitForTimeout(900);
  }

  // =========================================================================
  // CHAPTER 01: Modernized v2 Landing Page -> Opt-in One-Click Demo Login
  // =========================================================================
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await showCaption(
    1,
    "온보딩 · 인증",
    "WMS Lite — 멀티테넌트 창고 운영 관제 SaaS",
    "Next.js 16 · PostgreSQL 17 RLS · 불변 원장 · SHA-256 멱등성 · 읽기 전용 AI 도우미를 통합한 웹 기반 WMS입니다.",
    3800,
  );
  await page.getByRole("link", { name: "운영 관제 로그인 →" }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fv2/);
  await showCaption(
    1,
    "원클릭 체험",
    "안전한 옵트인 체험 로그인 (자격 증명 비노출)",
    "서버 환경 변수로 제어되는 /api/demo-login과 safeNextPath 검증을 통해 비밀번호 노출 없이 /dashboard/v2로 직행합니다.",
    3500,
  );
  await page.getByRole("button", { name: "체험 계정으로 바로 둘러보기" }).click();
  await expect(page).toHaveURL(/\/dashboard\/v2/);

  const warehouseSelect = page.getByRole("combobox", { name: "현재 창고" });
  await expect(warehouseSelect).toBeVisible();
  await expect(warehouseSelect.locator(`option[value="${fixture.warehouseId}"]`)).toHaveCount(1);
  await warehouseSelect.selectOption(fixture.warehouseId);
  await expect(page.getByRole("heading", { name: "운영 관제", exact: true })).toBeVisible();
  await expect(page.locator(".v2-alerts")).toContainText(fixture.urgentOrderExternal);

  // =========================================================================
  // CHAPTER 02: Control Tower KPIs, Priority Alerts & Read-Only AI Assistant
  // =========================================================================
  await showCaption(
    2,
    "운영 관제 · AI",
    "한 화면에서 위험을 발견하는 운영 관제 타워",
    "KPI 8개(납기 초과·승인 대기·보류 수량·재고 대사 일치)와 조치 필요 목록을 심각도 순으로 즉시 집계합니다.",
    4000,
  );
  await page.getByRole("button", { name: "오늘 납기 위험 주문 알려줘", exact: true }).click();
  await expect(page.locator(".v2-turn[data-role=assistant]").last()).toContainText(fixture.urgentOrderExternal);
  await showCaption(
    2,
    "AI 운영 도우미",
    "권한 경계 안에서만 조회하는 읽기 전용 AI 도우미",
    "Claude Tool Use 7개 조회 도구와 사용자·회사별 Rate Limit을 적용했고, API 키 없이도 빠른 질문이 시스템 조회로 즉시 답합니다.",
    3800,
  );
  await page.getByRole("button", { name: "곧 품절될 품목은?", exact: true }).click();
  await expect(page.locator(".v2-turn[data-role=assistant]").last()).toContainText("스페셜티 원두 1kg");
  await page.waitForTimeout(2400);

  // =========================================================================
  // CHAPTER 03: Throughput Charts, Stockout Forecasting & 5-Zone Warehouse Map
  // =========================================================================
  const throughputHeading = page.getByRole("heading", { name: "오늘 처리량 (한국 시간)", exact: true });
  await throughputHeading.scrollIntoViewIfNeeded();
  await showCaption(
    3,
    "처리량 · 실적",
    "원장 기반 시간대별 처리량 및 작업자별 실적 집계",
    "입고 수령·적치·피킹·출하의 24시간 흐름과 작업자별 실물 이동 수량을 불변 원장 SQL 집계로 실시간 표시합니다.",
    3600,
  );
  const forecastHeading = page.getByRole("heading", { name: "품절 예측", exact: true });
  await forecastHeading.scrollIntoViewIfNeeded();
  await showCaption(
    3,
    "품절 예측 · 배치",
    "28일 출하 원장 기반 품절 예측과 5개 구역 창고 배치도",
    "최근 7일(60%) + 28일(40%) 가중 소진량으로 예상 품절일·권장 발주량을 산출하고, 구역별 실물·예약·보류 상태를 시각화합니다.",
    4200,
  );
  const zoneHeading = page.getByRole("heading", { name: "창고 배치도", exact: true });
  await zoneHeading.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2600);

  // =========================================================================
  // CHAPTER 04: Live Inbound Inspection -> Storage Putaway (Q -> S/A)
  // =========================================================================
  await smoothScroll(0, 600);
  await page.getByRole("tab", { name: /^입고/ }).click();
  await page.getByRole("button", { name: new RegExp(fixture.overageReceiptExternal) }).click();
  await expect(page.getByRole("heading", { name: fixture.overageReceiptExternal, exact: true })).toBeVisible();
  await showCaption(
    4,
    "입고 실무",
    "입고 단계 분리 — 수령 · 검수 · 적치와 과납 보류",
    "예정 20 EA에 24 EA가 도착해 정상 20 EA는 검수 대기(Q), 초과 4 EA는 보류(B)로 분리되었습니다. 이제 검수·적치를 라이브로 확정합니다.",
    4200,
  );
  // Step 2: Inspect 20 EA as normal
  await page.getByRole("button", { name: /2 검수/ }).click();
  await completeActionEditor({
    reason: "외관·수량 전수 검수 정상",
    submitLabel: "검수 판정 확정",
  });
  await showCaption(
    4,
    "입고 검수 완료",
    "정상 판정 완료 — 이제 보관 위치로 적치해 가용 재고로 전환",
    "검수를 통과한 수량만 적치 대상이 되며, 정상 보관 위치로 적치하기 전까지는 출고 가용 재고(A)에 포함되지 않습니다.",
    3200,
  );
  // Step 3: Putaway 20 EA to STO-B
  await page.getByRole("button", { name: /3 적치/ }).click();
  await completeActionEditor({
    locationId: fixture.storeB,
    reason: "정상 보관 A-02 구역 적치 완료",
    submitLabel: "정상분 적치 확정",
  });
  await showCaption(
    4,
    "적치 완료 (Q → S·A)",
    "보관 위치 적치 확정 — 검수 대기(Q)에서 정상·가용 재고(S·A)로 원자 전환",
    "모든 현장 확정 요청은 고유 request_id와 페이로드 SHA-256 해시로 보호되어 네트워크 재시도 시에도 중복 반영되지 않습니다.",
    3400,
  );

  // =========================================================================
  // CHAPTER 05: Live Outbound Full Cycle (Reserve -> Pick -> Pack -> Ship)
  // =========================================================================
  await page.getByRole("tab", { name: "운영 관제", exact: true }).click();
  await expect(page.locator(".v2-alerts")).toContainText(fixture.urgentOrderExternal);
  await page
    .locator(".v2-alerts li")
    .filter({ hasText: fixture.urgentOrderExternal })
    .getByRole("button", { name: "열기", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: fixture.urgentOrderExternal, exact: true })).toBeVisible();
  await showCaption(
    5,
    "출고 풀사이클",
    "관제 경고 → 출고 작업 화면 즉시 연결 (① 예약 → ② 피킹 → ③ 포장 → ④ 출하)",
    "납기 초과 주문을 클릭해 바로 출고 화면으로 진입했습니다. 이제 예약부터 실제 인계·출하까지 전 단계를 라이브로 처리합니다.",
    4000,
  );

  // 5-1. Reserve
  const reserveBtn = page.getByRole("button", { name: "잔량 전체 예약", exact: true });
  await reserveBtn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(450);
  await reserveBtn.click();
  await expect(page.locator(".v2-badge").filter({ hasText: /미피킹 예약 22/ })).toBeVisible();
  await showCaption(
    5,
    "출고 ① 예약 완료",
    "가용 재고(A) → 예약(R) 확보 완료 · 다음 단계(피킹) 자동 안내",
    "다른 주문이 같은 재고를 이중 할당하지 못하도록 트랜잭션 락 안에서 예약 원행을 생성합니다.",
    3000,
  );

  // 5-2. Pick
  await page.getByRole("button", { name: /2 피킹/ }).click();
  await completeActionEditor({
    locationId: fixture.stage,
    reason: "보관 A-01 출고 피킹 후 포장 대기 이동",
    submitLabel: "피킹 확정",
  });
  await showCaption(
    5,
    "출고 ② 피킹 완료",
    "예약 원행 기반 피킹 확정 (S·R → P) · 포장 대기 구역 이동",
    "바코드 스캔 대조(또는 사유 남기는 검색 대체)로 오피킹·오위치를 차단하고 피킹 재고(P)로 이동합니다.",
    3000,
  );

  // 5-3. Pack
  await page.getByRole("button", { name: /3 포장/ }).click();
  await completeActionEditor({
    weightGrams: 4500,
    reason: "포장 검수 및 실측 무게 기록 완료",
    submitLabel: "포장 검수·완료 확정",
  });
  await showCaption(
    5,
    "출고 ③ 포장 완료",
    "완료 포장 생성 및 실측 무게(4,500g) 기록 · 배송지 스냅샷 보존",
    "포장에 저장된 배송지는 이후 주소록이 바뀌어도 과거 출하 명세를 변조하지 않도록 스냅샷으로 보존됩니다.",
    3000,
  );

  // 5-4. Handover & Ship
  await page.getByRole("button", { name: /4 인계·배송/ }).click();
  const shipForm = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "인계·출하 확정", exact: true }) })
    .first();
  await expect(shipForm).toBeVisible();
  await shipForm.scrollIntoViewIfNeeded();
  await page.waitForTimeout(450);
  await shipForm.locator("input[type='checkbox']").first().check();
  await shipForm.getByLabel("운송사 · 운송수단", { exact: true }).fill("한빛 로지스틱스 (자차 82가4510)");
  await shipForm.getByLabel("실제 인계자 이름", { exact: true }).fill("김현장");
  await shipForm.getByLabel("선택한 포장 전체를 실제 인계했습니다.", { exact: true }).check();
  await page.waitForTimeout(400);
  await shipForm.getByRole("button", { name: "인계·출하 확정", exact: true }).click();
  await expect(page.locator(".v2-success")).toBeVisible();
  await showCaption(
    5,
    "출고 ④ 출하 완료",
    "실제 인계 시점에 창고 재고 차감 · 배송 상태 추적 시작",
    "완료 포장 단위로 출하를 확정해 피킹 재고(P)를 차감하고, 출하 이후 운송·배송 완료·분실 이력까지 이어서 관리합니다.",
    3800,
  );

  // =========================================================================
  // CHAPTER 06: Overage Hold & Separation of Duties (Self-Approval Blocked)
  // =========================================================================
  await smoothScroll(0, 500);
  await page.getByRole("tab", { name: /^실사·승인/ }).click();
  await expect(page.getByRole("heading", { name: "다른 책임자의 승인", exact: true })).toBeVisible();
  await showCaption(
    6,
    "직무 분리 통제",
    "과납 인수 승인 — 본인 요청·실적의 자기 승인 원천 차단",
    "과납 4 EA를 요청한 작업자 본인 계정에서는 승인·반려 버튼이 비활성화되며, 같은 창고의 다른 적격 승인권자만 확정할 수 있습니다.",
    4200,
  );

  // =========================================================================
  // CHAPTER 07: Blind Cycle Count & Location Locking
  // =========================================================================
  await page.getByRole("button", { name: "위치 실사", exact: true }).click();
  await page.waitForTimeout(1000);
  await showCaption(
    7,
    "블라인드 실사",
    "위치 단위 실사 잠금과 장부 수량 숨김(Blind Count)",
    "실사 시작 시 해당 위치의 신규 예약·이동을 잠그고 장부 수량을 가린 채 실물을 입력하며, 차이는 승인 후 보상 원장으로 반영합니다.",
    4000,
  );

  // =========================================================================
  // CHAPTER 08: 7-Bucket Inventory Reconciliation & Immutable Stock Ledger
  // =========================================================================
  await page.getByRole("tab", { name: /^재고/ }).click();
  await page.waitForTimeout(1000);
  await showCaption(
    8,
    "7지표 재고 대사",
    "실물·가용·예약·피킹·검수·보류를 7개 버킷(H·S·A·R·P·Q·B)으로 구분",
    "장부 수량을 임의 보정하지 않고 매 트랜잭션마다 현재고·예약·피킹·불변 원장의 일치 여부를 자동 대사합니다.",
    3800,
  );
  await page.getByRole("button", { name: "원장·정정", exact: true }).click();
  await page.waitForTimeout(1200);
  await showCaption(
    8,
    "불변 재고 원장",
    "방금 실행한 검수·적치·피킹·출하가 실시간 기록된 불변 원장",
    "모든 수량 증감(+/-)과 작업자·요청 ID·처리 경계 버전이 보존되며, 과거 오류 수정은 덮어쓰기 대신 연결된 정정 기록으로 남습니다.",
    4200,
  );

  // =========================================================================
  // CHAPTER 09: Operations Administration Tour (Masters, Integration, Shift, IAM)
  // =========================================================================
  await page.getByRole("tab", { name: "기준정보", exact: true }).click();
  await page.waitForTimeout(1000);
  await showCaption(
    9,
    "기준정보 · CSV",
    "기준정보 관리 · CSV 대량 가져오기(미리보기/오류 리포트) · 내보내기",
    "품목·위치·거래처·배송지·바코드를 50건 페이지네이션과 검색으로 관리하고, CSV 수식 인젝션 방어와 바코드 인쇄를 지원합니다.",
    3600,
  );
  await page.getByRole("tab", { name: "외부 연계", exact: true }).click();
  await page.waitForTimeout(1000);
  await showCaption(
    9,
    "외부 연계 · 계약",
    "외부 ERP·TMS·시뮬레이터 연계를 위한 버전 기반 사건 처리",
    "동일 사건 중복 수신과 구버전 지시 역전을 차단하고, 격리된 실패 사건은 원인 확인 후 원래 사건 키로 안전하게 재처리합니다.",
    3600,
  );
  await page.getByRole("tab", { name: "교대·마감", exact: true }).click();
  await page.waitForTimeout(1000);
  await showCaption(
    9,
    "교대 · 마감",
    "미완료 업무 인수인계와 일일 대사 보고서",
    "교대 마감 시 미완료 입고·출고·승인 건의 다음 담당자 지정을 강제하고, 정합성 대사 결과와 함께 CSV 보고서를 생성합니다.",
    3400,
  );
  await page.getByRole("tab", { name: "계정·권한", exact: true }).click();
  await page.waitForTimeout(1000);
  await showCaption(
    9,
    "IAM · 보안 통제",
    "회사·역할·창고별 세분화 권한과 공용 단말 자동 잠금 정책",
    "관리자·운영 책임자·작업자·조회자 역할과 창고 접근 권한을 분리하고, 무활동 시간 초과 시 서버 세션을 자동 종료합니다.",
    3600,
  );

  // =========================================================================
  // CHAPTER 10: Multi-Tenant PostgreSQL FORCE RLS Isolation (Tenant B)
  // =========================================================================
  const tenantBCtx = await browser.newContext({ baseURL: origin });
  try {
    await signInApi(tenantBCtx, "admin.b@example.test");
    const cookiesB = await tenantBCtx.cookies();
    await recordCtx.clearCookies();
    await recordCtx.addCookies(cookiesB);
  } finally {
    await tenantBCtx.close();
  }
  await page.goto("/dashboard/v2");
  await expect(page.locator("header.v2-context")).toContainText("데모 고객사 B");
  await showCaption(
    10,
    "멀티테넌트 RLS",
    "PostgreSQL FORCE RLS — DB 수준 회사 데이터 완전 격리",
    "고객사 B 계정으로 전환하면 고객사 A의 창고·재고·주문·원장이 DB 정책에 의해 완전히 차단되며, 앱 계정은 RLS를 우회할 수 없습니다.",
    4600,
  );

  // Finish recording and encode clean web-playable H.264 MP4
  const video = page.video();
  await recordCtx.close();
  recordCtx = undefined;
  const webmPath = await video.path();
  const mp4Path = resolve(outDir, "v2-portfolio-demo.mp4");

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      webmPath,
      "-c:v",
      "libx264",
      "-crf",
      "23",
      "-preset",
      "medium",
      "-r",
      "24",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      mp4Path,
    ],
    { stdio: "inherit" },
  );

  const duration = Number(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", mp4Path],
      { encoding: "utf8" },
    ).trim(),
  );

  await writeFile(
    resolve(rawDir, "summary.json"),
    JSON.stringify({ mp4Path, durationSeconds: Number(duration.toFixed(1)), fixture }, null, 2) + "\n",
  );
  console.log(JSON.stringify({ mp4Path, durationSeconds: Number(duration.toFixed(1)), warehouse: fixture.warehouseId }));
} finally {
  if (recordCtx) await recordCtx.close();
  await seedCtx.close();
  await browser.close();
}
