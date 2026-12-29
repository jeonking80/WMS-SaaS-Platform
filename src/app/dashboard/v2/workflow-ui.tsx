"use client";
import { useEffect, useRef, useState } from "react";
import type { Line, Order, Receipt, Return } from "@/server/v2/workflow/types";
import { exportBusiness, exportShipments } from "./document-export";
import { printPackage } from "./package-print";
import { orderGuide, receiptGuide, type Guide } from "@/server/v2/insights/guide";
import { Delivery } from "./delivery-ui";
import { Field, nameOf, Note, printSheet, Submit, time, type Context } from "./common";
import { ActionEditor, type ActionRow } from "./action-editor";
import { Assignment, Create, Overage, pickListRows, Update } from "./workflow-forms";

export { ActionEditor, Assignment };

const number = (kind: string, index: number, external?: string) =>
  external ||
  `${kind === "receipt" ? "입고" : kind === "order" ? "주문" : "반품"} ${String(index + 1).padStart(4, "0")}`;
export function Workflow({
  c,
  kind,
  selected,
  select,
  compose = false,
  composed,
}: {
  c: Context;
  kind: "receipt" | "order" | "return";
  selected: { receipt: string; order: string; return: string };
  select: (kind: string, id: string) => void;
  compose?: boolean;
  composed?: () => void;
}) {
  const [query, setQuery] = useState(""),
    [stage, setStage] = useState("receive"),
    [creating, setCreating] = useState(false),
    [reason, setReason] = useState(""),
    [packages, setPackages] = useState<string[]>([]),
    [carrier, setCarrier] = useState(""),
    [handover, setHandover] = useState(c.userName || ""),
    [handed, setHanded] = useState(false);
  const detail = useRef<HTMLElement>(null),
    action = useRef<HTMLDivElement>(null);
  const all: (Receipt | Order | Return)[] =
    kind === "receipt" ? c.snapshot.receipts : kind === "order" ? c.snapshot.orders : c.snapshot.returns;
  const object = all.find((row) => row.id === selected[kind]);
  const guideOf = (row: Receipt | Order | Return): Guide =>
      kind === "order" ? orderGuide(row as Order, c.snapshot.packages) : receiptGuide(row as Receipt | Return),
    guide = object ? guideOf(object) : undefined;
  useEffect(() => {
    setStage(guide?.stage || (kind === "order" ? "reserve" : "receive"));
    setCreating(false);
    setPackages([]);
    setReason("");
    setHanded(false);
  }, [kind, selected[kind], object?.id]);
  useEffect(() => {
    if (compose) {
      setCreating(true);
      composed?.();
    }
  }, [compose]);
  const readyPackages = c.snapshot.packages.filter((row) => row.order_id === object?.id && row.status === "complete");
  useEffect(() => {
    if (stage === "ship" && readyPackages.length === 1)
      setPackages((value) => (value.length ? value : [readyPackages[0].id]));
  }, [stage, readyPackages.map((row) => row.id).join()]);
  const writable = c.role !== "viewer",
    manager = ["admin", "supervisor"].includes(c.role);
  const order = kind === "order" ? (object as Order | undefined) : undefined,
    receipt = kind === "receipt" ? (object as Receipt | undefined) : undefined,
    returned = kind === "return" ? (object as Return | undefined) : undefined;
  const currentPackages = c.snapshot.packages.filter((row) => row.order_id === object?.id),
    currentShipments = c.snapshot.shipments.filter((row) => row.lines.some((line) => line.order_id === object?.id));
  const list = all
    .map((row, index) => ({
      row,
      title: number(kind, index, "external_id" in row ? row.external_id : undefined),
      guide: guideOf(row),
    }))
    .filter(({ row, title }) =>
      `${title} ${row.lines.map((line) => nameOf(c.items, line.item_id)).join(" ")}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .toSorted((a, b) => Number(a.guide.done) - Number(b.guide.done));
  const stages =
    kind === "order"
      ? [
          ["reserve", "1 예약"],
          ["pick", "2 피킹"],
          ["pack", "3 포장"],
          ["ship", "4 인계·배송"],
          ["exception", "취소·파손·대체"],
        ]
      : [
          ["receive", "1 수령"],
          ["inspect", "2 검수"],
          ["putaway", "3 적치"],
          ["exception", "과납·잔량·보류"],
        ];
  function rows(lines: Line[], mode: "receive" | "cancel"): ActionRow[] {
    return lines
      .map((line) => ({
        id: line.id,
        item_id: line.item_id,
        available:
          mode === "receive"
            ? Math.max(0, line.quantity - line.received - line.cancelled)
            : Math.max(0, line.quantity - line.shipped - line.cancelled),
      }))
      .filter((row) => row.available > 0 || (kind === "receipt" && mode === "receive"));
  }
  function lots(mode: "inspect" | "putaway"): ActionRow[] {
    return ((object as Receipt | Return | undefined)?.lots || [])
      .map((lot, index) => ({
        id: lot.id,
        item_id: lot.item_id,
        location_id: lot.location_id,
        caption: `수령 실적 ${index + 1}${lot.overage ? " · 초과 도착분" : ""}`,
        available: mode === "inspect" ? lot.pending : lot.normal,
      }))
      .filter((row) => row.available > 0);
  }
  const base =
    kind === "order"
      ? { order_id: object?.id, expected_version: order?.version }
      : kind === "receipt"
        ? { receipt_id: object?.id, expected_version: receipt?.version }
        : { return_id: object?.id };
  const next = (step: string) => () => setStage(step);
  const reservable = order
    ? order.lines
        .map((line) => ({
          id: line.id,
          item_id: line.item_id,
          available: Math.max(
            0,
            line.quantity -
              line.shipped -
              line.cancelled -
              order.reservations.filter((r) => r.line_id === line.id).reduce((s, r) => s + r.quantity, 0) -
              order.picks.filter((p) => p.line_id === line.id).reduce((s, p) => s + p.active, 0),
          ),
        }))
        .filter((row) => row.available > 0)
    : [];
  const free = (item: string) =>
      c.snapshot.stock.filter((row) => row.item_id === item).reduce((sum, row) => sum + Number(row.A || 0), 0),
    short = reservable.some((row) => free(row.item_id) < row.available);
  const shipLines = currentPackages.filter((p) => packages.includes(p.id)).reduce((s, p) => s + p.lines.length, 0),
    shipBlocker = !packages.length
      ? "인계할 포장을 선택하세요."
      : shipLines > 20
        ? "선택한 포장의 명세 합계가 20을 넘습니다. 나누어 출하하세요."
        : !carrier.trim()
          ? "운송사·운송수단을 입력하세요."
          : !handover.trim()
            ? "실제 인계자 이름을 입력하세요."
            : !handed
              ? "포장을 실제로 넘겼으면 마지막 확인란을 체크하세요."
              : "";
  const flow =
      kind === "order" ? ["등록", "1 예약", "2 피킹", "3 포장", "4 인계·배송"] : ["등록", "1 수령", "2 검수", "3 적치"],
    noun = kind === "receipt" ? "입고예정" : kind === "order" ? "출고 주문" : "반품";
  function choose(id: string) {
    select(kind, id);
    setCreating(false);
    if (window.matchMedia("(max-width: 800px)").matches)
      requestAnimationFrame(() => detail.current?.scrollIntoView({ block: "start" }));
  }
  return (
    <div className="v2-split">
      <section className="v2-card v2-worklist">
        <div className="v2-toolbar">
          <h2>
            {kind === "receipt" ? "입고예정" : kind === "order" ? "출고 주문" : "고객 반품"}{" "}
            <span className="v2-count">{list.filter((entry) => !entry.guide.done).length}건 진행</span>
          </h2>
          {writable && (
            <button className={creating ? "" : "v2-primary"} onClick={() => setCreating(!creating)}>
              {creating ? "등록 닫기" : kind === "return" ? "원출하에서 반품 요청" : "신규 등록"}
            </button>
          )}
        </div>
        <Field label="업무 검색">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="업무번호·품목명" />
        </Field>
        <div className="v2-list">
          {list.map(({ row, title, guide: rowGuide }) => (
            <button
              key={row.id}
              className={`v2-job${object?.id === row.id ? " v2-selected" : ""}`}
              data-done={rowGuide.done}
              onClick={() => choose(row.id)}
            >
              {title}
              <small className="v2-job-next">{rowGuide.done ? "✓ 처리 완료" : `▶ ${rowGuide.title}`}</small>
              <small>
                {time(row.created_at)} · {row.lines.length}품목 · 총{" "}
                {row.lines.reduce((sum, line) => sum + line.quantity, 0)} / {kind === "order" ? "출하" : "수령"}{" "}
                {row.lines.reduce((sum, line) => sum + (kind === "order" ? line.shipped : line.received), 0)} EA
              </small>
            </button>
          ))}
        </div>
        {!list.length && (
          <p className="v2-empty">
            {query
              ? "검색 결과가 없습니다. 업무번호나 품목명을 다시 확인하세요."
              : writable
                ? `등록된 ${noun}이 없습니다. 오른쪽 위 「${kind === "return" ? "원출하에서 반품 요청" : "신규 등록"}」으로 시작하세요.`
                : `등록된 ${noun}이 없습니다.`}
          </p>
        )}
        <div className="v2-actions v2-subtle">
          <button
            type="button"
            onClick={() =>
              exportBusiness(
                c,
                kind,
                list.map((entry) => entry.row),
                all,
                query,
              )
            }
          >
            현재 검색 목록 CSV
          </button>
          {kind === "order" && (
            <button
              type="button"
              onClick={() =>
                exportShipments(
                  c,
                  list.map((entry) => entry.row),
                  query,
                )
              }
            >
              현재 검색 주문의 출하 CSV
            </button>
          )}
        </div>
      </section>
      <section ref={detail}>
        {creating && (
          <Create
            c={c}
            kind={kind}
            done={(id) => {
              select(kind, id);
              setCreating(false);
            }}
          />
        )}
        {object && !creating ? (
          <>
            <div className="v2-card">
              <div className="v2-toolbar">
                <h2>{number(kind, all.indexOf(object), "external_id" in object ? object.external_id : undefined)}</h2>
                <button
                  onClick={() =>
                    printSheet(
                      kind === "order" ? "피킹리스트" : "수령 명세",
                      `${c.company} · 업무 버전 ${"version" in object ? object.version : c.snapshot.version} · ${time(new Date().toISOString())}`,
                      kind === "order"
                        ? pickListRows(c, object as Order)
                        : [
                            ["품목", "계획 EA", "수령 EA", "취소 EA"],
                            ...object.lines.map((line) => [
                              nameOf(c.items, line.item_id),
                              line.quantity,
                              line.received,
                              line.cancelled,
                            ]),
                          ],
                    )
                  }
                >
                  명세 인쇄 / PDF
                </button>
              </div>
              {guide && (
                <div className="v2-next" data-done={guide.done}>
                  <span>{guide.done ? "완료" : "지금 할 일"}</span>
                  <strong>{guide.title}</strong>
                  <p>{guide.detail}</p>
                  {writable && !guide.done && stage !== guide.stage && (
                    <button type="button" className="v2-primary" onClick={() => setStage(guide.stage)}>
                      지금 할 단계로 이동
                    </button>
                  )}
                </div>
              )}
              <div className="v2-steps" aria-label="처리 단계">
                {stages.map(([key, caption]) => {
                  const step = guide?.steps.find((row) => row.key === key);
                  return (
                    <button
                      key={key}
                      aria-selected={stage === key}
                      data-state={step?.state || "extra"}
                      onClick={() => setStage(key)}
                    >
                      {caption}
                      <small aria-hidden="true">
                        {!step
                          ? "예외 처리"
                          : step.state === "todo"
                            ? `${step.count} ${step.unit} 남음`
                            : step.state === "done"
                              ? "✓ 완료"
                              : "대기 없음"}
                      </small>
                    </button>
                  );
                })}
              </div>
              <div className="v2-table">
                <table>
                  <thead>
                    <tr>
                      <th>품목</th>
                      <th>계획</th>
                      <th>{kind === "order" ? "출하" : "수령"}</th>
                      <th>취소</th>
                      <th>잔량</th>
                    </tr>
                  </thead>
                  <tbody>
                    {object.lines.map((line) => (
                      <tr key={line.id}>
                        <td>{nameOf(c.items, line.item_id)}</td>
                        <td>{line.quantity}</td>
                        <td>{kind === "order" ? line.shipped : line.received}</td>
                        <td>{line.cancelled}</td>
                        <td>
                          {Math.max(
                            0,
                            line.quantity - line.cancelled - (kind === "order" ? line.shipped : line.received),
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {writable && (order || receipt) && <Update c={c} object={order || receipt!} kind={kind} />}{" "}
              {order && (
                <div className="v2-badges">
                  <span className="v2-badge">미피킹 예약 {order.reservations.reduce((s, r) => s + r.quantity, 0)}</span>
                  <span className="v2-badge">유효 피킹 {order.picks.reduce((s, r) => s + r.active, 0)}</span>
                  <span className="v2-badge">누적 피킹 {order.picks.reduce((s, r) => s + r.quantity, 0)}</span>
                  <span className="v2-badge">파손 {order.picks.reduce((s, r) => s + r.damaged, 0)}</span>
                </div>
              )}
              {(receipt || returned) && (
                <div className="v2-badges">
                  <span className="v2-badge">검수 대기 {lots("inspect").reduce((s, r) => s + r.available, 0)}</span>
                  <span className="v2-badge">적치 대기 {lots("putaway").reduce((s, r) => s + r.available, 0)}</span>
                  <span className="v2-badge">보류 {(receipt || returned)!.lots.reduce((s, r) => s + r.hold, 0)}</span>
                </div>
              )}
            </div>
            {writable ? (
              <div className="v2-card v2-action" ref={action} key={`${kind}-${object.id}-${stage}`}>
                {(receipt || returned) && stage === "receive" && (
                  <ActionEditor
                    c={c}
                    title="실물 수령"
                    command={`${kind}.receive`}
                    base={base}
                    rows={rows(object.lines, "receive")}
                    idKey="line_id"
                    locationKinds={["RECEIVING"]}
                    max={kind !== "receipt"}
                    after={next("inspect")}
                    focus
                  />
                )}
                {(receipt || returned) && stage === "inspect" && (
                  <ActionEditor
                    c={c}
                    title="검수 판정"
                    command={`${kind}.inspect`}
                    base={base}
                    rows={lots("inspect")}
                    idKey="lot_id"
                    outcome
                    sourceScan
                    after={next("putaway")}
                    focus
                  />
                )}
                {(receipt || returned) && stage === "putaway" && (
                  <ActionEditor
                    c={c}
                    title="정상분 적치"
                    command={`${kind}.putaway`}
                    base={base}
                    rows={lots("putaway")}
                    idKey="lot_id"
                    locationKinds={["STORAGE"]}
                    focus
                  />
                )}
                {order && stage === "reserve" && (
                  <>
                    <h3>예약 · 부족분은 다음 차수로 남습니다</h3>
                    <Note>
                      예약은 출고할 재고를 다른 주문이 쓰지 못하게 확보하는 단계입니다. 전체 확보가 기본이며, 부족하면
                      아무 수량도 예약하지 않습니다.
                    </Note>
                    {reservable.length > 0 && (
                      <div className="v2-table">
                        <table>
                          <thead>
                            <tr>
                              <th>품목</th>
                              <th>예약할 수량</th>
                              <th>창고 가용 (참고)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {reservable.map((row) => (
                              <tr key={row.id}>
                                <td>{nameOf(c.items, row.item_id)}</td>
                                <td>{row.available} EA</td>
                                <td className={free(row.item_id) < row.available ? "v2-danger" : ""}>
                                  {free(row.item_id)} EA{free(row.item_id) < row.available ? " · 부족" : ""}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {short && (
                      <p className="v2-alert">
                        가용재고가 부족한 품목이 있습니다. 「잔량 전체 예약」은 실패합니다. 「가능 수량만 예약」으로
                        있는 만큼 먼저 확보하거나, 입고·적치 후 다시 예약하세요.
                      </p>
                    )}
                    <div className="v2-actions">
                      <button
                        className={short ? "" : "v2-primary"}
                        disabled={c.busy || !reservable.length}
                        onClick={() =>
                          void c.run("order.reserve", { ...base, partial: false }).then((result) => {
                            if (result) setStage("pick");
                          })
                        }
                      >
                        잔량 전체 예약
                      </button>
                      <button
                        className={short ? "v2-primary" : ""}
                        disabled={c.busy || !reservable.length}
                        onClick={() =>
                          void c.run("order.reserve", { ...base, partial: true }).then((result) => {
                            if (result) setStage("pick");
                          })
                        }
                      >
                        가능 수량만 예약
                      </button>
                    </div>
                    <details>
                      <summary>수량·위치를 지정해서 예약</summary>
                      <ActionEditor
                        c={c}
                        title="지정 수량 예약"
                        command="order.reserve"
                        base={{ ...base, partial: true }}
                        rows={reservable}
                        idKey="line_id"
                        locationKinds={["STORAGE"]}
                        skipScan
                        after={next("pick")}
                      />
                    </details>
                    {order.reservations.some((r) => r.quantity > 0) && (
                      <details>
                        <summary>미피킹 예약 해제</summary>
                        <ActionEditor
                          c={c}
                          title="예약 해제"
                          command="order.release"
                          base={base}
                          rows={order.reservations
                            .filter((row) => row.quantity > 0)
                            .map((row) => ({
                              id: row.id,
                              item_id: row.item_id,
                              location_id: row.location_id,
                              available: row.quantity,
                            }))}
                          idKey="reservation_id"
                          reasonRequired
                        />
                      </details>
                    )}
                  </>
                )}
                {order && stage === "pick" && (
                  <>
                    <ActionEditor
                      c={c}
                      title="피킹"
                      command="order.pick"
                      base={base}
                      rows={order.reservations
                        .filter((row) => row.quantity > 0)
                        .map((row) => ({
                          id: row.id,
                          item_id: row.item_id,
                          location_id: row.location_id,
                          available: row.quantity,
                        }))}
                      idKey="reservation_id"
                      locationKinds={["STAGING", "SHIPPING"]}
                      sourceScan
                      after={next("pack")}
                      focus
                    />
                    <details>
                      <summary>실물 부족 발견 · 예약 해제·위치 점검</summary>
                      <Note>
                        확인한 수량만 먼저 부분 피킹하세요. 부족 예약은 해제하고 의심 위치의 신규 예약을 차단합니다.
                        장부 재고는 실사 승인 전까지 차감하지 않습니다.
                      </Note>
                      <ActionEditor
                        c={c}
                        title="부족 예약 해제·위치 점검 요청"
                        command="order.shortage"
                        base={base}
                        rows={order.reservations
                          .filter((row) => row.quantity > 0)
                          .map((row) => ({
                            id: row.id,
                            item_id: row.item_id,
                            location_id: row.location_id,
                            available: row.quantity,
                          }))}
                        idKey="reservation_id"
                        reasonRequired
                        skipScan
                      />
                    </details>
                  </>
                )}
                {order && stage === "pack" && (
                  <>
                    <ActionEditor
                      c={c}
                      title="포장 검수·완료"
                      command="package.create"
                      base={base}
                      rows={order.picks
                        .map((row, index) => ({
                          id: row.id,
                          item_id: row.item_id,
                          location_id: row.location_id,
                          available: Math.max(0, row.active - row.packed - row.cancel_pending),
                          caption: `원피킹 ${index + 1} · 원주문행 ${order.lines.findIndex((line) => line.id === row.line_id) + 1}`,
                        }))
                        .filter((row) => row.available > 0)}
                      idKey="pick_id"
                      sourceScan
                      after={next("ship")}
                      focus
                    />
                    <Note>
                      포장당 최대 20명세입니다. 같은 품목이어도 원주문행·원피킹·위치가 다르면 별도 명세입니다.
                    </Note>
                    {currentPackages
                      .filter((p) => p.status === "complete")
                      .map((p, index) => (
                        <div key={p.id} className="v2-badge">
                          포장 {index + 1} · {p.lines.length}명세 · 무게{" "}
                          {p.weight_grams === undefined ? "미입력" : `${p.weight_grams} g`}
                          <button
                            disabled={c.busy}
                            onClick={() =>
                              void c.run("package.unpack", { package_id: p.id, reason: reason || "내용 재확인" })
                            }
                          >
                            포장 해제
                          </button>
                        </div>
                      ))}
                  </>
                )}
                {order && stage === "ship" && (
                  <>
                    <form
                      className="v2-work"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void c
                          .run("shipment.create", { package_ids: packages, carrier, handover_by: handover || c.userId })
                          .then((result) => {
                            if (result) {
                              setPackages([]);
                              setHanded(false);
                            }
                          });
                      }}
                    >
                      <h3>완료 포장 전체 인계</h3>
                      {!readyPackages.length && (
                        <p className="v2-empty">출하할 완료 포장이 없습니다. 3 포장 단계에서 포장을 먼저 완료하세요.</p>
                      )}
                      {currentPackages
                        .filter((p) => p.status === "complete")
                        .map((p, index) => (
                          <label className="v2-checkbox" key={p.id}>
                            <input
                              type="checkbox"
                              checked={packages.includes(p.id)}
                              onChange={(e) =>
                                setPackages((value) =>
                                  e.target.checked ? [...value, p.id] : value.filter((id) => id !== p.id),
                                )
                              }
                            />
                            포장 {index + 1} · {p.lines.length}명세 · {p.lines.reduce((s, l) => s + l.quantity, 0)} EA ·
                            무게 {p.weight_grams === undefined ? "미입력" : `${p.weight_grams} g`}{" "}
                            <button type="button" onClick={() => printPackage(c, p, order)}>
                              명세 인쇄
                            </button>
                          </label>
                        ))}
                      <Note>
                        선택 {packages.length}포장 ·{" "}
                        {currentPackages.filter((p) => packages.includes(p.id)).reduce((s, p) => s + p.lines.length, 0)}
                        명세 / 최대20. 포장 일부만 출하하려면 먼저 해제·분할하세요.
                      </Note>
                      <Field label="운송사 · 운송수단">
                        <input
                          value={carrier}
                          onChange={(e) => setCarrier(e.target.value)}
                          placeholder="예: 한진택배, 자차 12가3456"
                          required
                        />
                      </Field>
                      <Field label="실제 인계자 이름">
                        <input value={handover} onChange={(e) => setHandover(e.target.value)} required />
                      </Field>
                      <label className="v2-checkbox">
                        <input
                          type="checkbox"
                          checked={handed}
                          onChange={(e) => setHanded(e.target.checked)}
                          required
                        />
                        선택한 포장 전체를 실제 인계했습니다.
                      </label>
                      {shipBlocker && (
                        <p className="v2-blocker" aria-live="polite">
                          {shipBlocker}
                        </p>
                      )}
                      <Submit disabled={c.busy || !packages.length || shipLines > 20}>인계·출하 확정</Submit>
                    </form>
                    {currentShipments.map((shipment, index) => (
                      <Delivery key={shipment.id} c={c} shipment={shipment} index={index} />
                    ))}
                  </>
                )}
                {stage === "exception" && (
                  <>
                    {(receipt || returned) && object && (
                      <div className="v2-card">
                        <ActionEditor
                          c={c}
                          title="품질 보류 해제·검수 대기 이동"
                          command="hold.release"
                          base={{}}
                          rows={(receipt || returned)!.lots
                            .filter((lot) => !lot.overage && lot.hold > 0)
                            .map((lot) => ({
                              id: lot.id,
                              item_id: lot.item_id,
                              location_id: lot.location_id,
                              available: lot.hold,
                            }))}
                          idKey="lot_id"
                          locationKinds={["RECEIVING"]}
                          reasonRequired
                          after={next("inspect")}
                        />
                      </div>
                    )}
                    <Field label="사유">
                      <input value={reason} onChange={(e) => setReason(e.target.value)} required />
                    </Field>
                    {receipt && (
                      <>
                        <div className="v2-actions">
                          {!receipt.lines.some((line) => line.received > 0) && (
                            <button
                              disabled={c.busy || !reason}
                              onClick={() => void c.run("receipt.cancel", { ...base, reason })}
                            >
                              미수령 예정 취소
                            </button>
                          )}
                          <button
                            disabled={c.busy || !reason}
                            onClick={() => void c.run("receipt.close.request", { ...base, reason })}
                          >
                            미수령 잔량 마감 승인 요청
                          </button>
                        </div>
                        {receipt.lots
                          .filter((lot) => lot.overage && lot.hold > 0)
                          .map((lot, index) => (
                            <Overage
                              key={lot.id}
                              c={c}
                              lot={lot}
                              index={index}
                              reason={reason}
                              after={next("inspect")}
                            />
                          ))}
                      </>
                    )}
                    {returned && (
                      <button
                        disabled={c.busy || !reason}
                        onClick={() => void c.run("return.close", { return_id: returned.id, reason })}
                      >
                        승인 미수령 잔량 마감
                      </button>
                    )}
                    {order && (
                      <>
                        <ActionEditor
                          c={c}
                          title="주문 잔량 취소 요청"
                          command="order.cancel"
                          base={base}
                          rows={rows(order.lines, "cancel")}
                          idKey="line_id"
                          reasonRequired
                        />
                        <Note>피킹·포장 완료분은 취소 대기로 남습니다. 포장 해제 후 실물 반납을 확정하세요.</Note>
                        <ActionEditor
                          c={c}
                          title="취소품 실물 반납"
                          command="order.return_picked"
                          base={base}
                          rows={order.picks
                            .filter((p) => p.cancel_pending > 0 && p.packed === 0)
                            .map((p) => ({ id: p.id, item_id: p.item_id, available: p.cancel_pending }))}
                          idKey="pick_id"
                          locationKinds={["STORAGE", "HOLD"]}
                          outcome
                          reasonRequired
                        />
                        {manager && (
                          <>
                            <ActionEditor
                              c={c}
                              title="주문 유지 · 파손 격리"
                              command="order.damage"
                              base={base}
                              rows={order.picks
                                .filter((p) => p.active - p.packed - p.cancel_pending > 0)
                                .map((p) => ({
                                  id: p.id,
                                  item_id: p.item_id,
                                  location_id: p.location_id,
                                  available: p.active - p.packed - p.cancel_pending,
                                }))}
                              idKey="pick_id"
                              locationKinds={["HOLD"]}
                              reasonRequired
                              after={next("reserve")}
                            />
                            <Note>
                              파손 격리는 P→B, 유효 피킹 점유만 해소합니다. 주문 취소량은 변하지 않습니다. 같은 주문의
                              예약→피킹→포장으로 대체합니다.
                            </Note>
                          </>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            ) : (
              <p className="v2-card">조회 권한입니다. 처리와 확정은 작업자에게 요청하세요.</p>
            )}
            {!writable &&
              order &&
              stage === "ship" &&
              currentShipments.map((shipment, index) => (
                <Delivery key={shipment.id} c={c} shipment={shipment} index={index} />
              ))}
            <div className="v2-card">
              <div className="v2-actions">
                <button onClick={() => action.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                  현재 단계 잔량 계속
                </button>
                {stages[stages.findIndex((s) => s[0] === stage) + 1] && (
                  <button onClick={() => setStage(stages[stages.findIndex((s) => s[0] === stage) + 1][0])}>
                    처리된 수량의 다음 단계
                  </button>
                )}
              </div>
              <Assignment c={c} objectType={kind} objectId={object.id} />
            </div>
          </>
        ) : (
          !creating && (
            <div className="v2-card v2-intro">
              <h2>{noun} 처리 순서</h2>
              <ol className="v2-flow">
                {flow.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <p>
                목록에서 업무를 고르면 지금 해야 할 단계가 자동으로 열립니다.
                {writable
                  ? ` 새 업무는 「${kind === "return" ? "원출하에서 반품 요청" : "신규 등록"}」으로 만듭니다.`
                  : ""}
              </p>
            </div>
          )
        )}
      </section>
    </div>
  );
}
