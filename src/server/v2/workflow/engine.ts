import { takeOwnedWorkflowState, type OwnedWorkflowState } from "./owned-state";
import type { Count, Lot, WorkflowContext, WorkflowState } from "./types";
import { refreshStockLocations } from "./location-projection";
import { approvalActorExcluded } from "./approval-eligibility";
import { genericHoldOwnership, pendingGenericHold } from "./hold-ownership";
import { timeSync } from "../../timing-diagnostics";
import {
  applyAdjustment,
  approval,
  change,
  correctionVersionCurrent,
  countChanges,
  fail,
  find,
  inspect,
  integer,
  location,
  locked,
  lots,
  manager,
  object,
  overageCapacity,
  putaway,
  receivedPending,
  requiredReason,
  rows,
  stock,
  text,
  uuid,
} from "./engine-primitives";
import { applyInboundCommand } from "./commands-inbound";
import { applyOutboundCommand } from "./commands-outbound";
import { reconcile, snapshot } from "./reconcile";

export { fail, integer, object, reconcile, snapshot, text, uuid };

/** Produces a new aggregate only; persistence commits this with stock, ledger and request atomically. */
export function applyCommand(
  original: WorkflowState,
  command: string,
  p: Record<string, unknown>,
  ctx: WorkflowContext,
): { state: WorkflowState; result: Record<string, unknown> } {
  const draft = timeSync("workflow.state_clone", () => structuredClone(original));
  return applyDraft(draft, command, p, ctx, original);
}

/** Internal consuming path; not re-exported by the public workflow facade.
 * Caller discards the owned graph after any failure and retains storage provenance. */
export function applyOwnedCommand(
  ownership: OwnedWorkflowState,
  command: string,
  p: Record<string, unknown>,
  ctx: WorkflowContext,
) {
  const { state, previousStock, accounting } = takeOwnedWorkflowState(ownership);
  return { ...applyDraft(state, command, p, ctx, accounting), previousStock };
}

function applyDraft(
  s: WorkflowState,
  command: string,
  p: Record<string, unknown>,
  ctx: WorkflowContext,
  original: { ledger_count?: number; ledger: { length: number } },
): { state: WorkflowState; result: Record<string, unknown> } {
  s.holds ??= [];
  s.location_blocks ??= [];
  const result: Record<string, unknown> = {};
  ctx = { ...ctx, command };
  const handled = applyInboundCommand(s, command, p, ctx, result) || applyOutboundCommand(s, command, p, ctx, result);
  if (!handled) {
    switch (command) {
      case "stock.inspect": {
        inspect(s, ctx, { lots: s.holds }, p);
        break;
      }
      case "stock.putaway": {
        putaway(s, ctx, { lots: s.holds }, p);
        break;
      }
      case "stock.move":
      case "stock.hold": {
        requiredReason(p);
        for (const x of rows(p.lines)) {
          const item = uuid(x.item_id);
          const q = integer(x.quantity);
          const from = location(s, ctx, x.from_location_id, ["STORAGE"]);
          const to = location(s, ctx, x.location_id, command === "stock.hold" ? ["HOLD"] : ["STORAGE"]);
          if (from === to) fail("SAME_LOCATION");
          if (stock(s, item, from).S - stock(s, item, from).R < q) fail("STOCK_OCCUPIED");
          change(s, ctx, item, from, "S", -q, p);
          change(s, ctx, item, to, command === "stock.hold" ? "B" : "S", q, p);
          if (command === "stock.hold") {
            const lot: Lot = {
              id: ctx.id(),
              line_id: ctx.id(),
              item_id: item,
              location_id: to,
              quantity: q,
              pending: 0,
              normal: 0,
              hold: q,
              putaway: 0,
              overage: false,
              approved: 0,
              released: 0,
            };
            s.holds.push(lot);
            result.lot_ids = [...((result.lot_ids as string[]) ?? []), lot.id];
          }
        }
        break;
      }
      case "count.start": {
        const loc = location(s, ctx, p.location_id, ["STORAGE", "RECEIVING", "HOLD"]);
        if (s.stock.some((x) => x.location_id === loc && (x.R > 0 || x.P > 0))) fail("LOCATION_OCCUPIED");
        const baseline = structuredClone(s.stock.filter((x) => x.location_id === loc));
        const c: Count = {
          id: ctx.id(),
          location_id: loc,
          actor_id: ctx.actor.id,
          version: 1,
          status: "counting",
          baseline,
          lines: [],
          recount: false,
          reason: "",
        };
        s.counts.push(c);
        result.id = c.id;
        break;
      }
      case "count.record": {
        const c = find(s.counts, p.count_id);
        if (c.status !== "counting") fail("INVALID_COUNT_STATE");
        const ls = rows(p.lines).map((x) => {
          if (!["S", "Q", "B"].includes(String(x.bucket))) fail("INVALID_BUCKET", 400);
          return {
            item_id: uuid(x.item_id),
            bucket: x.bucket as "S" | "Q" | "B",
            quantity: integer(x.quantity, true),
            recounted: p.recount === true,
          };
        });
        if (new Set(ls.map((x) => x.item_id + ":" + x.bucket)).size !== ls.length) fail("DUPLICATE_LINE", 400);
        for (const x of ls) {
          const existing = c.lines.findIndex((y) => y.item_id === x.item_id && y.bucket === x.bucket);
          if (existing >= 0) c.lines[existing] = x;
          else c.lines.push(x);
        }
        c.counter_id = ctx.actor.id;
        c.counter_ids = [...new Set([...(c.counter_ids ?? []), ctx.actor.id])];
        c.recount = p.recount === true;
        c.reason = typeof p.reason === "string" ? p.reason : "";
        c.version++;
        result.id = c.id;
        break;
      }
      case "count.submit": {
        const c = find(s.counts, p.count_id);
        if (c.status !== "counting" || !c.lines.length) fail("INVALID_COUNT_STATE");
        for (const b of c.baseline)
          for (const bucket of ["S", "Q", "B"] as const)
            if (b[bucket] > 0 && !c.lines.some((x) => x.item_id === b.item_id && x.bucket === bucket))
              fail("INCOMPLETE_COUNT");
        if (
          countChanges(s, c).length &&
          (!p.reason ||
            countChanges(s, c).some(
              (x) => !c.lines.find((l) => l.item_id === x.item_id && l.bucket === x.bucket)?.recounted,
            ))
        )
          fail("RECOUNT_REQUIRED");
        c.status = "submitted";
        c.version++;
        const a = approval(s, ctx, "count", c.id, c.version, 0, { lines: countChanges(s, c) }, requiredReason(p));
        c.submitted_by = ctx.actor.id;
        a.origin_actor_ids = [...new Set(c.counter_ids ?? [c.counter_id ?? c.actor_id])];
        result.id = a.id;
        result.count_id = c.id;
        break;
      }
      case "count.unlock": {
        manager(ctx);
        requiredReason(p);
        const c = find(s.counts, p.count_id);
        if (!["counting", "submitted"].includes(c.status)) fail("INVALID_COUNT_STATE");
        c.status = "unlocked";
        c.version++;
        result.id = c.id;
        break;
      }
      case "correction.request": {
        const ls = rows(p.lines);
        for (const x of ls) {
          uuid(x.item_id);
          location(s, ctx, x.location_id);
          integer(x.quantity, true, true);
          if (!["S", "Q", "B"].includes(String(x.bucket))) fail("INVALID_BUCKET", 400);
        }
        const a = approval(
          s,
          ctx,
          "correction",
          uuid(p.original_id),
          s.version,
          0,
          { lines: ls, ...(p.original_kind ? { original_kind: p.original_kind } : {}) },
          requiredReason(p),
        );
        a.origin_actor_ids = Array.isArray(p.source_actor_ids)
          ? p.source_actor_ids.filter((id): id is string => typeof id === "string")
          : [];
        result.id = a.id;
        break;
      }
      case "approval.decide": {
        manager(ctx);
        const a = find(s.approvals, p.approval_id);
        if (a.status !== "pending") fail("APPROVAL_ALREADY_DECIDED");
        if (approvalActorExcluded(s, a, ctx.actor.id)) fail("SELF_APPROVAL_FORBIDDEN", 403);
        if (typeof p.approve !== "boolean") fail("INVALID_INPUT", 400);
        a.decision_reason = requiredReason(p);
        if (p.approve) {
          if (a.type === "overage") {
            const lot = find(lots(s), a.target_id);
            if (lot.approved !== a.target_version || overageCapacity(lot) < lot.approved + a.quantity)
              fail("APPROVAL_STALE");
            lot.approved += a.quantity;
          } else if (a.type === "receipt.close") {
            const r = find(s.receipts, a.target_id);
            if (r.version !== a.target_version || r.closed) fail("APPROVAL_STALE");
            for (const l of r.lines) l.cancelled += receivedPending(l);
            r.closed = true;
            r.version++;
          } else if (a.type === "count") {
            const c = find(s.counts, a.target_id);
            if (c.version !== a.target_version || c.status !== "submitted" || !locked(s, c.location_id))
              fail("APPROVAL_STALE");
            applyAdjustment(
              s,
              ctx,
              object(a.data).lines as Record<string, unknown>[],
              { ...p, reason: a.reason, original_id: a.id },
              c,
            );
            c.status = "completed";
            c.version++;
            s.location_blocks = s.location_blocks.filter((x) => x.location_id !== c.location_id);
          } else {
            if (!correctionVersionCurrent(s, a)) fail("APPROVAL_STALE");
            applyAdjustment(s, ctx, a.data.lines as Record<string, unknown>[], {
              ...p,
              reason: a.reason,
              original_id: a.target_id,
            });
          }
        }
        a.status = p.approve ? "approved" : "rejected";
        a.decider_id = ctx.actor.id;
        a.decided_at = ctx.now;
        if (!p.approve && a.type === "count") {
          const c = find(s.counts, a.target_id);
          if (c.status === "submitted" && c.version === a.target_version) {
            c.status = "counting";
            c.version++;
          }
        }
        result.id = a.id;
        break;
      }
      case "task.assign": {
        if (
          p.unconfirmed_request_ids !== undefined &&
          (!Array.isArray(p.unconfirmed_request_ids) || p.unconfirmed_request_ids.length)
        )
          fail("UNCONFIRMED_RESULTS");
        const hold = p.object_type === "hold" ? s.holds.find((lot) => lot.id === p.object_id) : undefined;
        if (p.object_type === "hold" && (!hold || !pendingGenericHold(hold))) fail("HOLD_TASK_UNAVAILABLE");
        const current = hold
          ? genericHoldOwnership(s, hold).task
          : [...s.tasks].reverse().find((t) => t.object_id === p.object_id);
        if (ctx.actor.role === "worker" && (!current || current.assignee_id !== ctx.actor.id))
          fail("ASSIGNMENT_FORBIDDEN", 403);
        const t = {
          id: ctx.id(),
          object_type: text(p.object_type),
          object_id: uuid(p.object_id),
          assignee_id: text(p.assignee_id),
          reason: requiredReason(p),
          assigned_at: ctx.now,
        };
        const group =
          t.object_type === "receipt"
            ? s.receipts
            : t.object_type === "order"
              ? s.orders
              : t.object_type === "return"
                ? s.returns
                : t.object_type === "count"
                  ? s.counts
                  : t.object_type === "hold"
                    ? s.holds
                    : undefined;
        if (!group || !group.some((x) => x.id === t.object_id)) fail("NOT_FOUND", 404);
        s.tasks.push(t);
        result.id = t.id;
        break;
      }
      case "shift.close": {
        manager(ctx);
        if (!Array.isArray(p.unconfirmed_request_ids) || p.unconfirmed_request_ids.length) fail("UNCONFIRMED_RESULTS");
        const handover = Array.isArray(p.handover) ? p.handover.map(object) : fail("HANDOVER_REQUIRED", 400);
        const pending = [
          ...s.receipts
            .filter(
              (r) =>
                r.lines.some((l) => receivedPending(l) > 0) || r.lots.some((l) => l.pending + l.normal + l.hold > 0),
            )
            .map((r) => ({ type: "receipt", id: r.id })),
          ...s.orders
            .filter((o) => o.lines.some((l) => l.quantity > l.cancelled + l.shipped))
            .map((o) => ({ type: "order", id: o.id })),
          ...s.approvals.filter((a) => a.status === "pending").map((a) => ({ type: "approval", id: a.id })),
          ...s.counts.filter((c) => c.status === "counting").map((c) => ({ type: "count", id: c.id })),
          ...s.holds.filter(pendingGenericHold).map((lot) => ({ type: "hold", id: lot.id })),
          ...s.returns
            .filter((r) => !r.closed || r.lots.some((l) => l.pending + l.normal + l.hold > 0))
            .map((r) => ({ type: "return", id: r.id })),
        ];
        for (const x of pending) {
          const h = handover.find((h) => h.object_id === x.id && h.object_type === x.type);
          if (!h || !h.assignee_id || !h.reason) fail("HANDOVER_REQUIRED");
        }
        for (const h of handover)
          if (h.object_type === "hold" && !s.holds.some((lot) => lot.id === h.object_id && pendingGenericHold(lot)))
            fail("HOLD_TASK_UNAVAILABLE");
        for (const h of handover)
          s.tasks.push({
            id: ctx.id(),
            object_type: text(h.object_type),
            object_id: uuid(h.object_id),
            assignee_id: text(h.assignee_id),
            reason: text(h.reason),
            assigned_at: ctx.now,
          });
        const report = reconcile(s);
        if (!report.ok) fail("RECONCILIATION_FAILED");
        const shift = {
          id: ctx.id(),
          closed_at: ctx.now,
          business_day: new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Seoul",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date(ctx.now)),
          actor_id: ctx.actor.id,
          handover,
          reconciliation: report,
          version: s.version,
        };
        s.shifts.push(shift);
        result.id = shift.id;
        break;
      }
      default:
        fail("UNKNOWN_COMMAND", 400);
    }
  }
  refreshStockLocations(s, ctx.locations);
  s.ledger_count = (original.ledger_count ?? original.ledger.length) + s.ledger.length - original.ledger.length;
  s.version++;
  const r = timeSync("workflow.reconcile", () => reconcile(s));
  if (!r.ok) fail("RECONCILIATION_FAILED");
  return { state: s, result };
}
