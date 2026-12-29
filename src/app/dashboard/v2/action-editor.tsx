"use client";
import { useEffect, useRef, useState } from "react";
import { Field, nameOf, Note, options, Select, Submit, type Context } from "./common";

export type ActionRow = { id: string; item_id: string; available: number; location_id?: string; caption?: string };
type ActionProps = {
  c: Context;
  title: string;
  command: string;
  base: Record<string, unknown>;
  rows: ActionRow[];
  idKey: string;
  locationKinds?: string[];
  sourceScan?: boolean;
  outcome?: boolean;
  signed?: boolean;
  reasonRequired?: boolean;
  after?: (result: Record<string, unknown>) => void;
  max?: boolean;
  skipScan?: boolean;
  focus?: boolean;
};
export function ActionEditor({
  c,
  title,
  command,
  base,
  rows,
  idKey,
  locationKinds,
  sourceScan = false,
  outcome = false,
  reasonRequired = false,
  after,
  max = true,
  skipScan = false,
  focus = false,
}: ActionProps) {
  const [quantities, setQuantities] = useState<Record<string, number>>({}),
    [location, setLocation] = useState(""),
    [verdict, setVerdict] = useState("normal"),
    [reason, setReason] = useState(""),
    [manual, setManual] = useState(false),
    [scan, setScan] = useState(""),
    [scanStatus, setScanStatus] = useState(""),
    [verified, setVerified] = useState<string[]>([]),
    [sourceVerified, setSourceVerified] = useState<string[]>([]),
    [destinationVerified, setDestinationVerified] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [scans, setScans] = useState<Record<string, { barcode: string; count: number }[]>>({}),
    [receivingId, setReceivingId] = useState(() => crypto.randomUUID()),
    [weight, setWeight] = useState("");
  const chosen = rows.filter((row) => (quantities[row.id] || 0) > 0),
    needsScan =
      !skipScan &&
      (Boolean(locationKinds) ||
        sourceScan ||
        ["receipt.inspect", "return.inspect", "stock.inspect", "package.create"].includes(command));
  const locations = c.locations
    .filter((row) => !locationKinds || locationKinds.includes(String(row.kind || "STORAGE")))
    .sort(
      (a, b) => Number(a.priority || 100) - Number(b.priority || 100) || String(a.code).localeCompare(String(b.code)),
    );
  const matched =
    chosen.every(
      (row) =>
        verified.includes(row.item_id) &&
        (scans[row.id] || []).reduce(
          (sum, scan) => sum + scan.count * Number(c.barcodes.find((b) => b.barcode === scan.barcode)?.quantity || 1),
          0,
        ) === quantities[row.id] &&
        (!sourceScan || sourceVerified.includes(row.location_id || "")),
    ) &&
    (!locationKinds || destinationVerified);
  const scanned = (row: ActionRow) =>
      (scans[row.id] || []).reduce(
        (sum, entry) => sum + entry.count * Number(c.barcodes.find((b) => b.barcode === entry.barcode)?.quantity || 1),
        0,
      ),
    reasonNeeded = manual || reasonRequired || chosen.some((row) => (quantities[row.id] || 0) > row.available);
  const sourceDone = chosen.length
      ? chosen.every((row) => sourceVerified.includes(row.location_id || ""))
      : sourceVerified.length > 0,
    itemsDone =
      chosen.length > 0 && chosen.every((row) => verified.includes(row.item_id) && scanned(row) === quantities[row.id]),
    mismatch = chosen.find((row) => verified.includes(row.item_id) && scanned(row) !== quantities[row.id]);
  const scanBlocker =
    sourceScan && !sourceDone
      ? `${locationKinds ? "출발" : "현재"} 위치 바코드를 먼저 스캔하세요.`
      : locationKinds && !destinationVerified
        ? "도착 위치 바코드를 스캔하세요."
        : mismatch
          ? `${nameOf(c.items, mismatch.item_id)}: 스캔 합계 ${scanned(mismatch)} EA와 이번 수량 ${quantities[mismatch.id]} EA가 다릅니다. 더 스캔하거나 수량을 맞추세요.`
          : "품목 바코드를 스캔하세요. 스캔할 때마다 수량이 자동으로 늘어납니다.";
  const blocker = !rows.length
    ? ""
    : needsScan && !manual && (!chosen.length || !matched)
      ? scanBlocker
      : !chosen.length
        ? "처리할 품목을 체크하거나 이번 수량을 입력하세요."
        : chosen.length > 20
          ? "한 번에 최대 20명세까지 확정할 수 있습니다. 나누어 처리하세요."
          : command === "hold.release" && chosen.length !== 1
            ? "보류 해제는 한 번에 한 실적만 선택하세요."
            : locationKinds && !location
              ? "도착 위치를 선택하세요."
              : reasonNeeded && !reason.trim()
                ? manual
                  ? "검색으로 대조한 이유를 사유 칸에 입력하세요."
                  : "처리 사유를 입력하세요."
                : !confirmed
                  ? "실물과 위치를 확인했으면 아래 확인란을 체크하세요."
                  : "";
  const scanInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus && needsScan && window.matchMedia("(pointer: fine)").matches)
      scanInput.current?.focus({ preventScroll: true });
  }, [focus, needsScan]);
  function onScan() {
    const code = scan.trim();
    setScan("");
    setConfirmed(false);
    const barcode = c.barcodes.find((row) => row.barcode === code && row.active !== false);
    if (!barcode) {
      setScanStatus("바코드를 찾을 수 없습니다. 다시 스캔하거나 검색 대체 입력을 선택하세요.");
      return;
    }
    if (barcode.location_id) {
      const id = String(barcode.location_id);
      if (sourceScan) {
        if (!rows.some((row) => row.location_id === id)) {
          if (locations.some((row) => row.id === id)) {
            setLocation(id);
            setDestinationVerified(true);
            setScanStatus(`${nameOf(c.locations, id)} · 도착 위치 확인`);
            return;
          }
          setScanStatus("오위치입니다. 원래 피킹 위치를 확인하세요.");
          return;
        }
        setSourceVerified((value) => [...value, id]);
        setScanStatus(`${nameOf(c.locations, id)} · 출발 위치 확인`);
      } else if (locations.some((row) => row.id === id)) {
        setLocation(id);
        setDestinationVerified(true);
        setScanStatus(`${nameOf(c.locations, id)} · 도착 위치 확인`);
      } else setScanStatus("현재 단계에 사용할 수 없는 위치입니다.");
      return;
    }
    const id = String(barcode.item_id);
    const row = rows.find(
      (row) =>
        row.item_id === id &&
        ((scans[row.id] || []).reduce(
          (sum, scan) => sum + scan.count * Number(c.barcodes.find((b) => b.barcode === scan.barcode)?.quantity || 1),
          0,
        ) < row.available ||
          !max) &&
        (!sourceScan || sourceVerified.includes(row.location_id || "")),
    );
    if (!row) {
      setScanStatus("오품목 또는 잔량 초과입니다. 출발 위치와 원행을 확인하세요.");
      return;
    }
    setVerified((value) => [...value, id]);
    const existing = scans[row.id] || [];
    const next = existing.some((s) => s.barcode === code)
      ? existing.map((s) => (s.barcode === code ? { ...s, count: s.count + 1 } : s))
      : [...existing, { barcode: code, count: 1 }];
    setScans((values) => ({ ...values, [row.id]: next }));
    setQuantities((values) => ({
      ...values,
      [row.id]: next.reduce(
        (sum, entry) => sum + entry.count * Number(c.barcodes.find((b) => b.barcode === entry.barcode)?.quantity || 1),
        0,
      ),
    }));
    setScanStatus(`${nameOf(c.items, id)} · ${barcode.unit || "EA"} × 1 = ${Number(barcode.quantity || 1)} EA 추가`);
  }
  async function submit() {
    if (!chosen.length || chosen.length > 20 || (command === "hold.release" && chosen.length !== 1)) return;
    const payload = {
      ...base,
      ...(command === "package.create" && weight !== "" ? { weight_grams: Number(weight) } : {}),
      ...(command.endsWith(".receive") ? { receiving_id: receivingId } : {}),
      reason,
      manual_entry_reason: manual ? reason : undefined,
      lines: chosen.map((row) => ({
        [idKey]: idKey === "item_id" ? row.item_id : row.id,
        ...(command === "stock.move" || command === "stock.hold" ? { from_location_id: row.location_id } : {}),
        quantity: quantities[row.id],
        ...(locationKinds ? { location_id: location } : {}),
        ...(outcome ? { outcome: verdict } : {}),
        ...(needsScan
          ? {
              scanned_item_id: row.item_id,
              ...(sourceScan ? { scanned_location_id: row.location_id } : { scanned_location_id: location }),
              input_mode: manual ? "search" : "barcode",
              ...(!manual ? { scans: scans[row.id] } : {}),
            }
          : {}),
      })),
    };
    const result = await c.run(
      command,
      command === "hold.release"
        ? { ...base, reason, manual_entry_reason: manual ? reason : undefined, ...payload.lines[0] }
        : payload,
    );
    if (result) {
      setQuantities({});
      setWeight("");
      setReceivingId(crypto.randomUUID());
      setScans({});
      setVerified([]);
      setSourceVerified([]);
      setDestinationVerified(false);
      setConfirmed(false);
      after?.(result);
    }
  }
  return (
    <form
      className="v2-work"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>{title}</h3>
      {command === "hold.release" && rows.length > 1 && (
        <Note>보류 해제는 한 수령 실적씩 선택해 확인합니다. 다른 실적은 다음 차수로 계속 처리하세요.</Note>
      )}
      {needsScan && (
        <div className="v2-scanner">
          {!manual && (
            <ol className="v2-checklist" aria-label="스캔 순서">
              {sourceScan && <li data-done={sourceDone}>{locationKinds ? "출발 위치 스캔" : "현재 위치 스캔"}</li>}
              {locationKinds && <li data-done={destinationVerified}>도착 위치 스캔</li>}
              <li data-done={itemsDone}>품목 스캔 · 수량 자동 입력</li>
              <li data-done={confirmed}>확인 체크 후 확정</li>
            </ol>
          )}
          <Field
            label={
              sourceScan
                ? locationKinds
                  ? "출발 위치 → 도착 위치 → 품목 바코드 스캔"
                  : "현재 위치 → 품목 바코드 스캔"
                : "도착 위치 → 품목 바코드 스캔"
            }
          >
            <input
              ref={scanInput}
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onScan();
                }
              }}
              placeholder="키보드 스캐너 입력 후 Enter"
              autoComplete="off"
            />
          </Field>
          <button type="button" className="v2-scan-button" onClick={onScan}>
            스캔 확인
          </button>
          <p role="status" className="v2-note">
            {scanStatus || "상품을 반복 스캔하면 등록된 포장 단위만큼 누적됩니다."}
          </p>
          <label className="v2-checkbox">
            <input
              type="checkbox"
              checked={manual}
              onChange={(e) => {
                setManual(e.target.checked);
                setConfirmed(false);
              }}
            />
            스캔 실패 · 검색 선택으로 실물 대조
          </label>
        </div>
      )}
      <div className="v2-table">
        <table>
          <thead>
            <tr>
              <th>품목 · 체크하면 남은 수량 전체</th>
              <th>남은 수량</th>
              <th>이번 처리 수량 (EA)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.id}>
                <td>
                  <label className="v2-checkbox">
                    <input
                      type="checkbox"
                      checked={(quantities[row.id] || 0) > 0}
                      onChange={(e) => {
                        setQuantities((values) => ({ ...values, [row.id]: e.target.checked ? row.available : 0 }));
                        setConfirmed(false);
                      }}
                    />
                    {nameOf(c.items, row.item_id)}
                  </label>
                  <small>
                    {row.caption || `명세 ${index + 1}`}
                    {row.location_id ? ` · ${nameOf(c.locations, row.location_id)}` : ""}
                  </small>
                </td>
                <td>{row.available} EA</td>
                <td>
                  <input
                    aria-label={`${nameOf(c.items, row.item_id)} 명세 ${index + 1} 이번 수량`}
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min="0"
                    max={max ? row.available : undefined}
                    value={quantities[row.id] || 0}
                    onChange={(e) => {
                      setQuantities((values) => ({ ...values, [row.id]: Number(e.target.value) }));
                      setConfirmed(false);
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="v2-empty">이 단계에서 처리할 잔량이 없습니다. 다음 단계 또는 다른 실적을 확인하세요.</p>
      )}
      {locationKinds && (
        <Select
          label={
            !sourceScan
              ? "처리 도착 위치 · 우선순위 추천순"
              : locationKinds.includes("STAGING")
                ? "피킹 후 대기 위치"
                : locationKinds.includes("HOLD")
                  ? "보류 보관 위치"
                  : "도착 보관 위치"
          }
          value={location}
          onChange={(id) => {
            setLocation(id);
            setDestinationVerified(false);
            setConfirmed(false);
          }}
          options={options(locations)}
          required
        />
      )}
      {outcome && (
        <Field label="실물 판정">
          <select value={verdict} onChange={(e) => setVerdict(e.target.value)}>
            <option value="normal">정상</option>
            <option value="hold">보류 · 파손</option>
          </select>
        </Field>
      )}
      <>
        {command === "package.create" && (
          <Field label="포장 무게 (g, 선택)">
            <input
              type="number"
              min="1"
              max="1000000000"
              step="1"
              inputMode="numeric"
              value={weight}
              onChange={(e) => {
                setWeight(e.target.value);
                setConfirmed(false);
              }}
              placeholder="실측한 전체 포장 무게 · 1 kg = 1000 g"
            />
          </Field>
        )}
      </>
      <Field label={manual ? "검색 대체 사유 (필수)" : reasonNeeded ? "처리 사유 (필수)" : "메모 (선택)"}>
        <input value={reason} onChange={(e) => setReason(e.target.value)} required={reasonNeeded} />
      </Field>
      <label className="v2-checkbox">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} required />
        선택한 {chosen.length}명세 · {chosen.reduce((sum, row) => sum + (quantities[row.id] || 0), 0)} EA와 실물·위치를
        대조했습니다.
      </label>
      {chosen.length > 20 && (
        <p role="alert" className="v2-alert">
          최대 20명세입니다. 선택을 나누어 확정하세요.
        </p>
      )}
      {blocker && (
        <p className="v2-blocker" aria-live="polite">
          {blocker}
          {needsScan && !manual && (!chosen.length || !matched)
            ? " 스캔이 안 되면 「스캔 실패 · 검색 선택」을 체크하세요."
            : ""}
        </p>
      )}
      <Submit
        disabled={
          c.busy ||
          !chosen.length ||
          chosen.length > 20 ||
          (command === "hold.release" && chosen.length !== 1) ||
          !confirmed ||
          (needsScan && !manual && !matched)
        }
      >
        {title} 확정
      </Submit>
    </form>
  );
}
