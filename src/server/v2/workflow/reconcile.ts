import type { Bucket, Order, WorkflowState } from "./types";
import { firstPositions } from "./position-index";
import { timeSync } from "../../timing-diagnostics";

export function reconcile(s: WorkflowState) {
  const issues: string[] = [],
    baseline = firstPositions(s.ledger_base ?? []);
  const ledger = new Map<string, Map<string, Map<Bucket, number>>>(),
    reserved = new Map<string, Map<string, number>>(),
    picked = new Map<string, Map<string, number>>();
  const orderTotals = new Map<Order, { reserved: Map<string, number>; picked: Map<string, number> }>();
  const addPosition = (index: Map<string, Map<string, number>>, item: string, location: string, value: number) => {
    let locations = index.get(item);
    if (!locations) {
      locations = new Map();
      index.set(item, locations);
    }
    locations.set(location, (locations.get(location) ?? 0) + value);
  };
  // Preserve the original per-key addition order, including zero/negative values.
  for (const row of s.ledger) {
    let locations = ledger.get(row.item_id);
    if (!locations) {
      locations = new Map();
      ledger.set(row.item_id, locations);
    }
    let buckets = locations.get(row.location_id);
    if (!buckets) {
      buckets = new Map();
      locations.set(row.location_id, buckets);
    }
    buckets.set(row.bucket, (buckets.get(row.bucket) ?? 0) + row.delta);
  }
  for (const order of s.orders) {
    const totals = { reserved: new Map<string, number>(), picked: new Map<string, number>() };
    orderTotals.set(order, totals);
    for (const row of order.reservations) {
      addPosition(reserved, row.item_id, row.location_id, row.quantity);
      totals.reserved.set(row.line_id, (totals.reserved.get(row.line_id) ?? 0) + row.quantity);
    }
    for (const row of order.picks) {
      addPosition(picked, row.item_id, row.location_id, row.active);
      totals.picked.set(row.line_id, (totals.picked.get(row.line_id) ?? 0) + row.active);
    }
  }
  for (const st of s.stock) {
    for (const b of ["S", "R", "P", "Q", "B"] as const) {
      if (!Number.isSafeInteger(st[b]) || st[b] < 0) issues.push("NEGATIVE_OR_OVERFLOW");
      const balance =
        (baseline.get(st.item_id)?.get(st.location_id)?.[b] ?? 0) +
        (ledger.get(st.item_id)?.get(st.location_id)?.get(b) ?? 0);
      if (balance !== st[b]) issues.push("LEDGER_MISMATCH");
    }
    if (st.R > st.S) issues.push("OVER_RESERVED");
    if ((reserved.get(st.item_id)?.get(st.location_id) ?? 0) !== st.R) issues.push("RESERVATION_MISMATCH");
    if ((picked.get(st.item_id)?.get(st.location_id) ?? 0) !== st.P) issues.push("PICK_MISMATCH");
  }
  for (const order of s.orders) {
    const totals = orderTotals.get(order)!;
    for (const line of order.lines) {
      const need =
        line.quantity -
        line.cancelled -
        line.shipped -
        (totals.reserved.get(line.id) ?? 0) -
        (totals.picked.get(line.id) ?? 0);
      if (need < 0 || line.cancelled + line.shipped > line.quantity) issues.push("ORDER_QUANTITY_MISMATCH");
    }
  }
  return {
    ok: issues.length === 0,
    issues: [...new Set(issues)],
    stock_rows: s.stock.length,
    ledger_rows: s.ledger_count ?? s.ledger.length,
    version: s.version,
  };
}
export function snapshot(s: WorkflowState, blind = true) {
  const lockedLocations = new Set(
    s.counts.filter((c) => ["counting", "submitted"].includes(c.status)).map((c) => c.location_id),
  );
  return {
    ...s,
    counts: s.counts.map((c) => (blind && ["counting", "submitted"].includes(c.status) ? { ...c, baseline: [] } : c)),
    stock: s.stock.map((st) => ({
      ...st,
      A:
        lockedLocations.has(st.location_id) ||
        st.reservation_blocked ||
        (st.location_kind && st.location_kind !== "STORAGE")
          ? 0
          : st.S - st.R,
      H: st.S + st.P + st.Q + st.B,
      locked: lockedLocations.has(st.location_id),
    })),
    reconciliation: timeSync("workflow.snapshot_reconcile", () => reconcile(s)),
  };
}
