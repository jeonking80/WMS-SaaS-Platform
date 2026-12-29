"use client";
import { useState } from "react";
import type { Lot, Order, Receipt } from "@/server/v2/workflow/types";
import { businessDayAt, businessInputTime, businessInputTimestamp } from "./workflow-time";
import { Field, nameOf, Note, options, personLabel, Quantity, Select, Submit, time, type Context } from "./common";
import { ActionEditor } from "./action-editor";

export function Overage({
  c,
  lot,
  index,
  reason,
  after,
}: {
  c: Context;
  lot: Lot;
  index: number;
  reason: string;
  after: () => void;
}) {
  const qualityHold = Number(lot.quality_hold || 0),
    acceptAvailable = Math.max(0, Math.min(lot.quantity, lot.hold - qualityHold + lot.released) - lot.approved),
    releaseAvailable = Math.min(lot.hold, Math.max(0, lot.approved - lot.released) + qualityHold);
  const [quantity, setQuantity] = useState(() => Math.max(1, acceptAvailable));
  const requested = Math.min(quantity, acceptAvailable),
    recovery = lot.overage_recovery;
  return (
    <div className="v2-card">
      <h3>
        초과 도착분 {index + 1} · {nameOf(c.items, lot.item_id)}
      </h3>
      <Note>
        보류 {lot.hold} EA · 원과납 인수 승인 {lot.approved} EA · 원과납 해제 {lot.released} EA · 후속 품질 보류{" "}
        {qualityHold} EA. 승인만으로 정상 재고가 되지 않습니다.
      </Note>
      {recovery && (
        <div className="v2-alert">
          <h4>과납 이력 수량 복원 안내</h4>
          <p>
            이전 인수 승인 {recovery.previous_approved} EA → 확인된 인수 {recovery.approved} EA · 이전 해제{" "}
            {recovery.previous_released} EA → 확인된 원과납 해제 {recovery.released} EA
          </p>
          <p>
            기존 실적 {recovery.evidence_request_ids.length}건을 확인해 원과납 인수와 후속 품질 보류{" "}
            {recovery.quality_hold} EA를 구분했습니다. 이전 기록은 보존합니다.
          </p>
        </div>
      )}
      {acceptAvailable > 0 ? (
        <>
          <Note>추가 인수 승인 요청 가능 {acceptAvailable} EA. 최초 과납 중 아직 승인하지 않은 수량만 요청합니다.</Note>
          <Quantity value={requested} onChange={setQuantity} max={acceptAvailable} />
          <button
            disabled={c.busy || !reason || requested < 1 || !Number.isSafeInteger(requested)}
            onClick={() => void c.run("overage.request", { lot_id: lot.id, quantity: requested, reason })}
          >
            다른 책임자에게 과납 인수 승인 요청
          </button>
        </>
      ) : (
        <Note>원과납의 추가 인수 승인 대상이 없습니다.</Note>
      )}
      {qualityHold > 0 && (
        <Note>
          후속 검수에서 다시 보류한 실물은 인수 승인을 반복하지 않고 보류 해제 → 재검수 → 정상분 적치로 처리합니다.
        </Note>
      )}
      {releaseAvailable > 0 && (
        <ActionEditor
          c={c}
          title={qualityHold > 0 ? "후속 품질 보류 실물 확인·보류 해제" : "승인 과납 실물 확인·보류 해제"}
          command="hold.release"
          base={{}}
          rows={[{ id: lot.id, item_id: lot.item_id, location_id: lot.location_id, available: releaseAvailable }]}
          idKey="lot_id"
          locationKinds={["RECEIVING"]}
          reasonRequired
          after={after}
        />
      )}
    </div>
  );
}
export function Assignment({
  c,
  objectType,
  objectId,
  inheritedTask,
}: {
  c: Context;
  objectType: string;
  objectId: string;
  inheritedTask?: Context["snapshot"]["tasks"][number];
}) {
  const [person, setPerson] = useState(""),
    [reason, setReason] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  const current =
    c.snapshot.tasks
      .toReversed()
      .find((t) => t.object_id === objectId && (objectType !== "hold" || t.object_type === "hold")) ?? inheritedTask;
  const currentPerson = c.people.find((p) => p.userId === current?.assignee_id);
  const fromAutomation = current?.assignee_id.startsWith("machine:") === true,
    toAutomation = person.startsWith("machine:");
  const machineHandover = Boolean(person) && (fromAutomation || toAutomation);
  const transition =
    fromAutomation && !toAutomation
      ? "자동 작업에서 사람으로 인계"
      : !fromAutomation && toAutomation
        ? "사람에서 자동 작업으로 인계"
        : toAutomation
          ? "자동 작업 계정 교체"
          : "잔량 인계·작업 배정";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (machineHandover && !confirmed) return;
        void c
          .run("task.assign", {
            object_type: objectType,
            object_id: objectId,
            assignee_id: person,
            reason,
            unconfirmed_request_ids: [],
          })
          .then((result) => {
            if (result) {
              setPerson("");
              setReason("");
              setConfirmed(false);
            }
          });
      }}
    >
      <h3>담당자 · 잔량 인계</h3>
      <Note>
        현재 담당{" "}
        {current?.assignee_name
          ? `${fromAutomation ? "자동 작업" : "사람"} · ${current.assignee_name}`
          : currentPerson
            ? personLabel(currentPerson)
            : fromAutomation
              ? "자동 작업 계정 (현재 후보 조회 불가)"
              : current
                ? "이전 담당자 (현재 후보에서 제외)"
                : "미배정"}
        {current?.reason ? ` · ${current.reason}` : ""}. 완료 실적과 남은 수량은 유지됩니다.
      </Note>
      {(c.role === "admin" || c.role === "supervisor" || current?.assignee_id === c.userId) && (
        <>
          <Select
            label="다음 담당자"
            value={person}
            onChange={(id) => {
              setPerson(id);
              setConfirmed(false);
            }}
            options={c.people
              .filter((p) => p.status === "active" && p.warehouseIds.includes(c.warehouse) && p.role !== "viewer")
              .map((p) => ({ id: p.userId, label: personLabel(p) }))}
            required
          />
          {machineHandover && (
            <div className="v2-alert">
              <strong>{transition}</strong>
              <p>
                자동 실행기에서 일시정지하고 진행 중 명령이 끝난 뒤, 미확인 요청을 원래 키로 조회해 모두 확인하세요.
                인계 후에는 새 담당자만 같은 업무의 남은 작업을 처리합니다. 시험 계정은 시험 환경과 허용 창고에서만
                선택할 수 있습니다.
              </p>
              <label className="v2-checkbox">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} required />
                자동 실행을 일시정지하고 미확인 결과가 없음을 확인했으며 선택한 담당자로 전환합니다.
              </label>
            </div>
          )}
          <Field label="인계 사유 · 다음 작업">
            <input value={reason} onChange={(e) => setReason(e.target.value)} required />
          </Field>
          <Submit disabled={c.busy || (machineHandover && !confirmed)}>{transition}</Submit>
        </>
      )}
      {c.role === "worker" && current?.assignee_id !== c.userId && (
        <Note>운영 책임자가 먼저 본인에게 배정해야 합니다. 다른 담당자의 업무를 가져올 수 없습니다.</Note>
      )}
    </form>
  );
}
export function Create({ c, kind, done }: { c: Context; kind: string; done: (id: string) => void }) {
  const [external, setExternal] = useState(""),
    [partner, setPartner] = useState(""),
    [destination, setDestination] = useState(""),
    [due, setDue] = useState(""),
    [lines, setLines] = useState([{ item_id: "", quantity: 1 }]),
    [shipment, setShipment] = useState(""),
    [originalOrder, setOriginalOrder] = useState(""),
    [originalReturn, setOriginalReturn] = useState("");
  const origin = c.snapshot.shipments.find((s) => s.id === shipment);
  const partners = options(c.partners.filter((row) => (kind === "receipt" ? row.supplier : row.customer))),
    addresses = options(c.destinations.filter((row) => Boolean(partner) && row.partner_id === partner)),
    free = (item: string) =>
      c.snapshot.stock.filter((row) => row.item_id === item).reduce((sum, row) => sum + Number(row.A || 0), 0);
  if (kind === "return")
    return (
      <div className="v2-card">
        <h2>원출하에 연결한 반품 요청</h2>
        <Select
          label="원출하"
          value={shipment}
          onChange={setShipment}
          options={c.snapshot.shipments.map((s, index) => ({
            id: s.id,
            label: `출하 ${index + 1} · ${time(s.handed_over_at)} · ${s.lines.reduce((sum, l) => sum + l.quantity, 0)} EA`,
          }))}
        />
        {origin && (
          <ActionEditor
            c={c}
            title="반품 요청 승인"
            command="return.request"
            base={{ shipment_id: shipment }}
            rows={origin.lines.map((line) => ({ id: line.id, item_id: line.item_id, available: line.quantity }))}
            idKey="shipment_line_id"
            reasonRequired
            after={(result) => {
              if (result.id) done(String(result.id));
            }}
          />
        )}
      </div>
    );
  return (
    <div className="v2-card">
      <form
        className="v2-work"
        onSubmit={(e) => {
          e.preventDefault();
          const dueAt = businessInputTimestamp(due);
          if (!dueAt) return;
          void c
            .run(`${kind}.create`, {
              external_id: external || undefined,
              ...(kind === "receipt"
                ? { supplier_id: partner || undefined, expected_at: dueAt }
                : {
                    delivery: {
                      partner_id: partner || undefined,
                      delivery_destination_id: destination || undefined,
                      ...c.destinations.find((d) => d.id === destination),
                    },
                    due_at: dueAt,
                    original_order_id: originalOrder || undefined,
                    original_return_id: originalReturn || undefined,
                  }),
              lines,
            })
            .then((result) => {
              if (result?.id) done(String(result.id));
            });
        }}
      >
        <h2>{kind === "receipt" ? "입고예정 등록" : "출고 주문 등록"}</h2>
        <Note>
          {kind === "receipt"
            ? "들어올 물품을 미리 등록합니다. 등록만으로 재고는 늘지 않고, 물품이 도착하면 1 수령 단계에서 실제 수량을 확정합니다."
            : "내보낼 주문을 등록합니다. 등록만으로 재고는 줄지 않고, 1 예약 단계에서 재고를 확보한 뒤 피킹·포장·출하합니다."}{" "}
          날짜는 한국시간입니다.
        </Note>
        <div className="v2-grid">
          <Field label="외부 업무번호">
            <input
              value={external}
              onChange={(e) => setExternal(e.target.value)}
              placeholder="선택 · 거래처 문서번호 (비우면 자동 번호)"
            />
          </Field>
          <Field label={kind === "receipt" ? "입고 예정일" : "납기"}>
            <input type="datetime-local" required value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
        <div className="v2-actions v2-quick" aria-label="날짜 빠른 입력">
          <button type="button" onClick={() => setDue(businessDayAt(0, 18))}>
            오늘 18:00
          </button>
          <button type="button" onClick={() => setDue(businessDayAt(1, 9))}>
            내일 09:00
          </button>
          <button type="button" onClick={() => setDue(businessDayAt(1, 18))}>
            내일 18:00
          </button>
        </div>
        <Select
          label={kind === "receipt" ? "공급처" : "납품처"}
          value={partner}
          onChange={(id) => {
            setPartner(id);
            setDestination("");
          }}
          options={partners}
          required
        />
        {!partners.length && (
          <p className="v2-alert">
            등록된 {kind === "receipt" ? "공급처" : "납품처"}가 없습니다. 관리자가 「기준정보·CSV」에서 거래처를 먼저
            등록해야 합니다.
          </p>
        )}
        {kind === "order" && (
          <Select label="배송지 주소록" value={destination} onChange={setDestination} options={addresses} required />
        )}
        {kind === "order" && partner && !addresses.length && (
          <p className="v2-alert">
            선택한 납품처에 등록된 배송지가 없습니다. 「기준정보·CSV」에서 배송지를 먼저 등록하세요.
          </p>
        )}
        {kind === "order" && (
          <details>
            <summary>추가 주문 · 반품 재배송 연결</summary>
            <Select
              label="연결 원주문"
              value={originalOrder}
              onChange={setOriginalOrder}
              options={c.snapshot.orders.map((order, index) => ({
                id: order.id,
                label: order.external_id || `주문 ${index + 1}`,
              }))}
            />
            <Select
              label="연결 반품"
              value={originalReturn}
              onChange={setOriginalReturn}
              options={c.snapshot.returns.map((returned, index) => ({
                id: returned.id,
                label: `반품 ${index + 1} · ${time(returned.created_at)}`,
              }))}
            />
            <Note>기존 주문의 누적 출하·취소 이력을 유지하고 별도 주문으로 처리합니다.</Note>
          </details>
        )}
        {lines.map((line, index) => (
          <div className="v2-grid" key={index}>
            <Select
              label={`품목 ${index + 1}`}
              value={line.item_id}
              onChange={(id) =>
                setLines((value) => value.map((row, i) => (i === index ? { ...row, item_id: id } : row)))
              }
              options={options(c.items)}
              required
            />
            <Quantity
              label={`품목 ${index + 1} 예정 수량 (EA)`}
              value={line.quantity}
              onChange={(quantity) =>
                setLines((value) => value.map((row, i) => (i === index ? { ...row, quantity } : row)))
              }
            />
            {kind === "order" && line.item_id && (
              <p className={free(line.item_id) < line.quantity ? "v2-note v2-danger" : "v2-note"}>
                창고 가용 {free(line.item_id)} EA (참고)
                {free(line.item_id) < line.quantity ? " · 부족분은 입고 후 예약" : ""}
              </p>
            )}
            {lines.length > 1 && (
              <button type="button" onClick={() => setLines((value) => value.filter((_, i) => i !== index))}>
                명세 {index + 1} 삭제
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          disabled={lines.length >= 100}
          onClick={() => setLines((value) => [...value, { item_id: "", quantity: 1 }])}
        >
          품목행 추가 ({lines.length}/100)
        </button>
        <Submit disabled={c.busy}>등록 · 재고 변동 없음</Submit>
        <Note>등록하면 바로 {kind === "receipt" ? "1 수령" : "1 예약"} 단계 화면으로 이어집니다.</Note>
      </form>
    </div>
  );
}
export function Update({ c, object, kind }: { c: Context; object: Receipt | Order; kind: string }) {
  const [opened, setOpened] = useState(false),
    [editVersion, setEditVersion] = useState(object.version),
    [lines, setLines] = useState(
      object.lines.map((line) => ({ id: line.id, item_id: line.item_id, quantity: line.quantity })),
    ),
    [destination, setDestination] = useState(""),
    [reason, setReason] = useState(""),
    [planned, setPlanned] = useState(() =>
      businessInputTime(kind === "order" ? (object as Order).due_at : (object as Receipt).expected_at),
    );
  const order = kind === "order" ? (object as Order) : null;
  const originalPlanned = businessInputTime(
    kind === "order" ? (object as Order).due_at : (object as Receipt).expected_at,
  );
  const quantityLocked = Boolean(
    order && (order.reservations.length || order.picks.length || order.lines.some((l) => l.shipped || l.cancelled)),
  );
  return (
    <details
      open={opened}
      onToggle={(e) => {
        const opening = e.currentTarget.open;
        setOpened(opening);
        if (opening) {
          setEditVersion(object.version);
          setPlanned(originalPlanned);
          setLines(object.lines.map((line) => ({ id: line.id, item_id: line.item_id, quantity: line.quantity })));
        }
      }}
    >
      <summary>예정 수량·주문 배송지 수정</summary>
      <Note>예정일·납기는 한국시간 (Asia/Seoul)으로 입력합니다.</Note>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const plannedAt = businessInputTimestamp(planned);
          if (!plannedAt) return;
          const address = c.destinations.find((d) => d.id === destination);
          void c
            .run(`${kind}.update`, {
              [kind === "order" ? "order_id" : "receipt_id"]: object.id,
              expected_version: editVersion,
              [kind === "order" ? "due_at" : "expected_at"]: plannedAt,
              ...(!quantityLocked ? { lines } : {}),
              ...(address
                ? { delivery: { ...address, delivery_destination_id: address.id, partner_id: address.partner_id } }
                : {}),
              reason,
            })
            .then((result) => {
              if (result) setOpened(false);
            });
        }}
      >
        <Note>
          {quantityLocked
            ? "예약·피킹 이후 수량 축소는 잔량 취소로 처리합니다. 증량은 연결된 추가 주문으로 접수하세요."
            : "수정 전 완료 실적은 보존합니다. 최신 버전과 수량을 확인한 뒤 저장하세요."}
        </Note>
        {lines.map((line, index) => (
          <div key={line.id} className="v2-grid">
            <p>{nameOf(c.items, line.item_id)}</p>
            <Quantity
              label={`수정 수량 ${index + 1} EA`}
              disabled={quantityLocked}
              value={line.quantity}
              onChange={(quantity) =>
                setLines((rows) => rows.map((row, i) => (i === index ? { ...row, quantity } : row)))
              }
            />
          </div>
        ))}
        <Field label={kind === "order" ? "변경 납기" : "변경 입고 예정일"}>
          <input type="datetime-local" required value={planned} onChange={(e) => setPlanned(e.target.value)} />
        </Field>
        {order && (
          <Select
            label="변경할 배송지"
            value={destination}
            onChange={setDestination}
            options={options(c.destinations)}
          />
        )}
        <Field label="수정 사유">
          <input value={reason} onChange={(e) => setReason(e.target.value)} required />
        </Field>
        <Submit disabled={c.busy || (quantityLocked && !destination && planned === originalPlanned)}>
          현재 버전 확인·변경 저장
        </Submit>
      </form>
    </details>
  );
}

export function pickListRows(c: Context, order: Order): unknown[][] {
  return [
    ["원주문행", "품목", "예약 출발 위치", "남은 예약 EA", "누적 피킹 EA", "현재 담당"],
    ...order.reservations.map((reservation) => [
      order.lines.findIndex((line) => line.id === reservation.line_id) + 1,
      nameOf(c.items, reservation.item_id),
      nameOf(c.locations, reservation.location_id),
      reservation.quantity,
      reservation.picked,
      c.snapshot.tasks.toReversed().find((task) => task.object_id === order.id)?.assignee_name ||
        c.people.find(
          (person) =>
            person.userId === c.snapshot.tasks.toReversed().find((task) => task.object_id === order.id)?.assignee_id,
        )?.name ||
        "미배정",
    ]),
  ];
}
