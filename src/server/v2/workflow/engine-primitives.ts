import { DomainError } from "../../api";
import type {
  Approval,
  Bucket,
  Count,
  Line,
  Lot,
  Order,
  Receipt,
  Return,
  Stock,
  WorkflowContext,
  WorkflowState,
} from "./types";
import { approvalRoleAllowed } from "./approval-eligibility";

export function fail(code: string, status = 409): never {
  throw new DomainError(status, code);
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_INPUT", 400);
  return value as Record<string, unknown>;
}
export function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 1000) fail("INVALID_INPUT", 400);
  return value.trim();
}
export function uuid(value: unknown): string {
  const v = text(value);
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(v)) fail("INVALID_INPUT", 400);
  return v;
}
export function integer(value: unknown, zero = false, signed = false): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    Math.abs(value) > 1_000_000_000 ||
    (!signed && value < (zero ? 0 : 1))
  )
    fail("INVALID_QUANTITY", 400);
  return value;
}
export function rows(value: unknown, max = 20): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max)
    fail(value instanceof Array && value.length > max ? "SPLIT_REQUIRED" : "INVALID_INPUT", 400);
  return value.map(object);
}
export function find<T extends { id: string }>(list: T[], id: unknown): T {
  const v = list.find((x) => x.id === id);
  if (!v) fail("NOT_FOUND", 404);
  return v;
}
export function sum<T>(list: T[], fn: (x: T) => number) {
  return list.reduce((a, x) => a + fn(x), 0);
}
export function manager(ctx: WorkflowContext) {
  if (!approvalRoleAllowed(ctx.actor.role)) fail("APPROVAL_FORBIDDEN", 403);
}
export function requiredReason(p: Record<string, unknown>) {
  return text(p.reason);
}
export function mutableVersion(target: { version: number }, p: Record<string, unknown>) {
  if (p.expected_version !== undefined && integer(p.expected_version, true) !== target.version)
    fail("VERSION_CONFLICT");
}
export function makeLine(p: Record<string, unknown>, ctx: WorkflowContext): Line {
  const item = uuid(p.item_id);
  if (!ctx.items.some((i) => i.id === item && i.active)) fail("ITEM_UNAVAILABLE");
  return {
    id: p.id === undefined ? ctx.id() : uuid(p.id),
    item_id: item,
    quantity: integer(p.quantity),
    received: 0,
    cancelled: 0,
    shipped: 0,
  };
}
export function uniqueIds(list: { id: string }[]) {
  if (new Set(list.map((x) => x.id)).size !== list.length) fail("DUPLICATE_LINE", 400);
}
export function stock(s: WorkflowState, item: string, loc: string): Stock {
  let row = s.stock.find((x) => x.item_id === item && x.location_id === loc);
  if (!row) {
    row = { item_id: item, location_id: loc, S: 0, R: 0, P: 0, Q: 0, B: 0 };
    s.stock.push(row);
  }
  return row;
}
export function locked(s: WorkflowState, loc: string) {
  return s.counts.some((c) => c.location_id === loc && ["counting", "submitted"].includes(c.status));
}
export function location(s: WorkflowState, ctx: WorkflowContext, id: unknown, kinds?: string[]): string {
  const loc = uuid(id);
  const ref = ctx.locations.find((x) => x.id === loc && x.active);
  if (!ref) fail("LOCATION_UNAVAILABLE");
  if (locked(s, loc)) fail("LOCATION_LOCKED");
  if (kinds && ref.kind && !kinds.includes(ref.kind)) fail("LOCATION_TYPE_FORBIDDEN");
  return loc;
}
export function change(
  s: WorkflowState,
  ctx: WorkflowContext,
  item: string,
  loc: string,
  bucket: Bucket,
  delta: number,
  p: Record<string, unknown>,
) {
  if (!delta) return;
  if (!ctx.items.some((i) => i.id === item && i.active)) fail("ITEM_UNAVAILABLE");
  const r = stock(s, item, loc);
  r[bucket] += delta;
  if (!Number.isSafeInteger(r[bucket]) || r[bucket] < 0 || r.R > r.S) fail("INSUFFICIENT_STOCK");
  s.ledger.push({
    id: ctx.id(),
    item_id: item,
    location_id: loc,
    bucket,
    delta,
    request_id: ctx.request_id,
    actor_id: ctx.actor.id,
    command: ctx.command,
    reason: typeof p.reason === "string" ? p.reason : "",
    ...(typeof p.original_id === "string" ? { original_id: p.original_id } : {}),
    created_at: ctx.now,
  });
}
export function lots(s: WorkflowState): Lot[] {
  return [...s.receipts, ...s.returns].flatMap((x) => x.lots).concat(s.holds ?? []);
}
export function addLot(
  s: WorkflowState,
  ctx: WorkflowContext,
  parent: Receipt | Return,
  line: Line,
  quantity: number,
  loc: string,
  overage = false,
  p: Record<string, unknown> = {},
) {
  const lot: Lot = {
    id: ctx.id(),
    line_id: line.id,
    item_id: line.item_id,
    location_id: loc,
    quantity,
    pending: overage ? 0 : quantity,
    normal: 0,
    hold: overage ? quantity : 0,
    putaway: 0,
    overage,
    approved: 0,
    released: 0,
    quality_hold: 0,
    received_by: ctx.actor.id,
  };
  parent.lots.push(lot);
  change(s, ctx, line.item_id, loc, overage ? "B" : "Q", quantity, p);
  return lot;
}
export function orderNeed(o: Order, line: Line) {
  return (
    line.quantity -
    line.cancelled -
    line.shipped -
    sum(
      o.reservations.filter((r) => r.line_id === line.id),
      (r) => r.quantity,
    ) -
    sum(
      o.picks.filter((x) => x.line_id === line.id),
      (x) => x.active,
    )
  );
}
export function receivedPending(l: Line) {
  return Math.max(0, l.quantity - l.received - l.cancelled);
}
// Acquisition approval is consumed once; later quality holds cannot create new excess arrivals.
export function overageCapacity(lot: Lot) {
  return Math.min(lot.quantity, lot.hold - (lot.quality_hold ?? 0) + lot.released);
}
export function approval(
  s: WorkflowState,
  ctx: WorkflowContext,
  type: Approval["type"],
  target_id: string,
  target_version: number,
  quantity: number,
  data: Record<string, unknown>,
  reason: string,
): Approval {
  const a: Approval = {
    id: ctx.id(),
    type,
    target_id,
    target_version,
    quantity,
    data,
    reason,
    requester_id: ctx.actor.id,
    request_id: ctx.request_id,
    requested_at: ctx.now,
    origin_actor_ids: [],
    status: "pending",
  };
  s.approvals.push(a);
  return a;
}
export function inspect(s: WorkflowState, ctx: WorkflowContext, parent: { lots: Lot[] }, p: Record<string, unknown>) {
  for (const x of rows(p.lines)) {
    const lot = find(parent.lots, x.lot_id);
    const q = integer(x.quantity);
    if (lot.pending < q) fail("EXCEEDS_PENDING");
    location(s, ctx, lot.location_id);
    if (x.outcome === "normal") {
      lot.pending -= q;
      lot.normal += q;
    } else if (x.outcome === "hold") {
      lot.pending -= q;
      lot.hold += q;
      if (lot.overage) lot.quality_hold = (lot.quality_hold ?? 0) + q;
      change(s, ctx, lot.item_id, lot.location_id, "Q", -q, p);
      change(s, ctx, lot.item_id, lot.location_id, "B", q, p);
    } else fail("INVALID_OUTCOME", 400);
  }
}
export function putaway(s: WorkflowState, ctx: WorkflowContext, parent: { lots: Lot[] }, p: Record<string, unknown>) {
  for (const x of rows(p.lines)) {
    const lot = find(parent.lots, x.lot_id);
    const q = integer(x.quantity);
    if (lot.normal < q) fail("INSPECTION_REQUIRED");
    location(s, ctx, lot.location_id);
    const to = location(s, ctx, x.location_id, ["STORAGE"]);
    lot.normal -= q;
    lot.putaway += q;
    change(s, ctx, lot.item_id, lot.location_id, "Q", -q, p);
    change(s, ctx, lot.item_id, to, "S", q, p);
  }
}
export function releaseReservation(
  s: WorkflowState,
  ctx: WorkflowContext,
  o: Order,
  id: unknown,
  q: number,
  p: Record<string, unknown>,
) {
  const r = find(o.reservations, id);
  if (q > r.quantity) fail("EXCEEDS_RESERVED");
  location(s, ctx, r.location_id);
  r.quantity -= q;
  change(s, ctx, r.item_id, r.location_id, "R", -q, p);
}
export function countChanges(s: WorkflowState, c: Count): Record<string, unknown>[] {
  return c.lines
    .map((x) => {
      const before = c.baseline.find((b) => b.item_id === x.item_id);
      return {
        item_id: x.item_id,
        location_id: c.location_id,
        bucket: x.bucket,
        quantity: x.quantity - (before?.[x.bucket] ?? 0),
      };
    })
    .filter((x) => x.quantity !== 0);
}
// A shift report stores the exact workflow version immediately before its neutral
// handover. Every intervening version must be accounted for; gaps stay stale.
export function correctionVersionCurrent(s: WorkflowState, a: Approval) {
  let expected = a.target_version + 1;
  const shifts = new Set(
    s.shifts.map((report) => report.version).filter((version): version is number => Number.isSafeInteger(version)),
  );
  while (expected < s.version && shifts.has(expected)) expected++;
  return expected === s.version;
}
export function applyAdjustment(
  s: WorkflowState,
  ctx: WorkflowContext,
  entries: Record<string, unknown>[],
  p: Record<string, unknown>,
  count?: Count,
) {
  for (const x of entries) {
    const item = uuid(x.item_id);
    const loc = count ? count.location_id : location(s, ctx, x.location_id);
    if (!ctx.items.some((i) => i.id === item && i.active)) fail("ITEM_UNAVAILABLE");
    if (!["S", "Q", "B"].includes(String(x.bucket))) fail("INVALID_BUCKET", 400);
    const b = x.bucket as "S" | "Q" | "B";
    const q = integer(x.quantity, true, true);
    if (q < 0 && b === "S" && stock(s, item, loc).S - stock(s, item, loc).R < -q) fail("STOCK_OCCUPIED");
    change(s, ctx, item, loc, b, q, p);
    if (q > 0 && b !== "S") {
      s.holds.push({
        id: ctx.id(),
        line_id: ctx.id(),
        item_id: item,
        location_id: loc,
        quantity: q,
        pending: b === "Q" ? q : 0,
        normal: 0,
        hold: b === "B" ? q : 0,
        putaway: 0,
        overage: false,
        approved: 0,
        released: 0,
      });
    } else if (q < 0 && b !== "S") {
      let remaining = -q;
      for (const lot of lots(s).filter((x) => x.item_id === item && x.location_id === loc)) {
        const fields = b === "B" ? (["hold"] as const) : (["pending", "normal"] as const);
        for (const field of fields) {
          const n = Math.min(remaining, lot[field]);
          lot[field] -= n;
          if (field === "hold" && lot.quality_hold !== undefined) lot.quality_hold -= Math.min(n, lot.quality_hold);
          remaining -= n;
        }
        if (!remaining) break;
      }
    }
  }
}
