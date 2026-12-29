import type { Receipt, Return, WorkflowContext, WorkflowState } from "./types";
import { genericHoldOwnership } from "./hold-ownership";
import {
  addLot,
  approval,
  change,
  fail,
  find,
  inspect,
  integer,
  location,
  lots,
  makeLine,
  mutableVersion,
  overageCapacity,
  putaway,
  receivedPending,
  requiredReason,
  rows,
  sum,
  text,
  uniqueIds,
  uuid,
} from "./engine-primitives";

/** Handles inbound receipt, overage/hold release, and customer return commands. */
export function applyInboundCommand(
  s: WorkflowState,
  command: string,
  p: Record<string, unknown>,
  ctx: WorkflowContext,
  result: Record<string, unknown>,
): boolean {
  switch (command) {
    case "receipt.create": {
      const ls = rows(p.lines, 100).map((x) => makeLine(x, ctx));
      uniqueIds(ls);
      if (p.external_id && s.receipts.some((r) => r.external_id === p.external_id)) fail("EXTERNAL_ID_CONFLICT");
      const r: Receipt = {
        id: ctx.id(),
        ...(p.external_id ? { external_id: text(p.external_id) } : {}),
        version: 1,
        lines: ls,
        lots: [],
        closed: false,
        created_at: ctx.now,
        ...(p.expected_at ? { expected_at: text(p.expected_at) } : {}),
        ...(p.supplier_id ? { supplier_id: uuid(p.supplier_id), supplier: p.supplier ?? {} } : {}),
      };
      s.receipts.push(r);
      result.id = r.id;
      break;
    }
    case "receipt.update": {
      const r = find(s.receipts, p.receipt_id);
      mutableVersion(r, p);
      if (r.closed) fail("RECEIPT_CLOSED");
      if (p.expected_at !== undefined) r.expected_at = text(p.expected_at);
      const lines = rows(p.lines, 100).map((x) => {
        const old = find(r.lines, x.id);
        if (old.item_id !== x.item_id) fail("IMMUTABLE_ITEM");
        const quantity = integer(x.quantity);
        if (quantity < Math.min(old.received, old.quantity) + old.cancelled) fail("BELOW_RECEIVED");
        return { ...old, quantity };
      });
      uniqueIds(lines);
      if (lines.length !== r.lines.length) fail("IMMUTABLE_LINES");
      r.lines = lines;
      r.version++;
      result.id = r.id;
      break;
    }
    case "receipt.receive": {
      const r = find(s.receipts, p.receipt_id);
      mutableVersion(r, p);
      if (r.closed) fail("RECEIPT_CLOSED");
      const receiving = uuid(p.receiving_id ?? ctx.request_id);
      if (s.receiving_ids.includes(receiving)) fail("RECEIVING_ALREADY_CONFIRMED");
      const ids: string[] = [];
      for (const x of rows(p.lines)) {
        const line = find(r.lines, x.line_id);
        const q = integer(x.quantity);
        const loc = location(s, ctx, x.location_id, ["RECEIVING"]);
        const normal = Math.min(q, receivedPending(line));
        if (normal) ids.push(addLot(s, ctx, r, line, normal, loc, false, p).id);
        if (q > normal) {
          requiredReason(p);
          const suggested = ctx.locations
            .filter((l) => l.active && l.kind === "HOLD")
            .sort(
              (a, b) => (a.priority ?? 100) - (b.priority ?? 100) || (a.code ?? a.id).localeCompare(b.code ?? b.id),
            )[0];
          const holdLocation = location(s, ctx, x.hold_location_id ?? suggested?.id ?? loc, ["HOLD"]);
          ids.push(addLot(s, ctx, r, line, q - normal, holdLocation, true, p).id);
        }
        line.received += q;
      }
      r.version++;
      s.receiving_ids.push(receiving);
      result.id = r.id;
      result.lot_ids = ids;
      break;
    }
    case "receipt.inspect": {
      const r = find(s.receipts, p.receipt_id);
      inspect(s, ctx, r, p);
      r.version++;
      result.id = r.id;
      break;
    }
    case "receipt.putaway": {
      const r = find(s.receipts, p.receipt_id);
      putaway(s, ctx, r, p);
      r.version++;
      result.id = r.id;
      break;
    }
    case "receipt.cancel": {
      const r = find(s.receipts, p.receipt_id);
      if (r.lines.some((l) => l.received > 0)) fail("CLOSE_APPROVAL_REQUIRED");
      requiredReason(p);
      mutableVersion(r, p);
      for (const l of r.lines) l.cancelled += receivedPending(l);
      r.closed = true;
      r.version++;
      result.id = r.id;
      break;
    }
    case "receipt.close.request": {
      const r = find(s.receipts, p.receipt_id);
      if (r.closed) fail("RECEIPT_CLOSED");
      const a = approval(
        s,
        ctx,
        "receipt.close",
        r.id,
        r.version,
        sum(r.lines, receivedPending),
        {},
        requiredReason(p),
      );
      a.origin_actor_ids = [...new Set(r.lots.map((l) => l.received_by).filter((id): id is string => !!id))];
      result.id = a.id;
      break;
    }
    case "overage.request": {
      const lot = find(lots(s), p.lot_id);
      const q = integer(p.quantity);
      if (
        !lot.overage ||
        lot.approved + q > overageCapacity(lot) ||
        s.approvals.some((a) => a.type === "overage" && a.target_id === lot.id && a.status === "pending")
      )
        fail("INVALID_OVERAGE");
      const a = approval(s, ctx, "overage", lot.id, lot.approved, q, {}, requiredReason(p));
      a.origin_actor_ids = lot.received_by ? [lot.received_by] : [];
      result.id = a.id;
      break;
    }
    case "hold.release": {
      requiredReason(p);
      const lot = find(lots(s), p.lot_id);
      const q = integer(p.quantity);
      const quality = lot.overage ? Math.min(q, lot.quality_hold ?? 0) : 0,
        acquisition = q - quality;
      if (lot.hold < q || (lot.overage && lot.approved - lot.released < acquisition)) fail("OVERAGE_APPROVAL_REQUIRED");
      location(s, ctx, lot.location_id);
      const to = location(s, ctx, p.location_id, ["RECEIVING"]);
      change(s, ctx, lot.item_id, lot.location_id, "B", -q, p);
      change(s, ctx, lot.item_id, to, "Q", q, p);
      lot.hold -= q;
      lot.released += lot.overage ? acquisition : q;
      if (lot.overage) lot.quality_hold = (lot.quality_hold ?? 0) - quality;
      if (to === lot.location_id) lot.pending += q;
      else if (lot.hold === 0 && lot.pending === 0 && lot.normal === 0) {
        lot.location_id = to;
        lot.pending = q;
      } else {
        const parent = [...s.receipts, ...s.returns].find((r) => r.lots.some((x) => x.id === lot.id)) ?? {
          lots: s.holds,
        };
        const child = {
          ...lot,
          id: ctx.id(),
          location_id: to,
          quantity: q,
          pending: q,
          normal: 0,
          hold: 0,
          putaway: 0,
          overage: false,
          approved: 0,
          released: 0,
          quality_hold: 0,
        };
        parent.lots.push(child);
        if (parent.lots === s.holds) {
          const owner = genericHoldOwnership(s, lot).task;
          if (owner)
            s.tasks.push({ ...owner, id: ctx.id(), object_type: "hold", object_id: child.id, assigned_at: ctx.now });
        }
      }
      result.id = lot.id;
      break;
    }
    case "return.request": {
      requiredReason(p);
      const sh = find(s.shipments, p.shipment_id);
      const ls = rows(p.lines).map((x) => {
        const source = find(sh.lines, x.shipment_line_id);
        const q = integer(x.quantity);
        const occupied = sum(
          s.returns.filter((z) => z.shipment_id === sh.id),
          (r) =>
            sum(
              r.lines.filter((l) => l.shipment_line_id === source.id),
              (l) => l.received + (r.closed ? 0 : l.quantity - l.received - l.cancelled),
            ),
        );
        if (q > source.quantity - occupied) fail("EXCEEDS_RETURNABLE");
        return { ...makeLine({ item_id: source.item_id, quantity: q }, ctx), shipment_line_id: source.id };
      });
      if (new Set(ls.map((x) => x.shipment_line_id)).size !== ls.length) fail("DUPLICATE_LINE", 400);
      const r: Return = { id: ctx.id(), shipment_id: sh.id, lines: ls, lots: [], closed: false, created_at: ctx.now };
      s.returns.push(r);
      result.id = r.id;
      break;
    }
    case "return.receive": {
      const r = find(s.returns, p.return_id);
      if (r.closed) fail("RETURN_CLOSED");
      const receiving = uuid(p.receiving_id ?? ctx.request_id);
      if (s.receiving_ids.includes(receiving)) fail("RECEIVING_ALREADY_CONFIRMED");
      const ids = [];
      for (const x of rows(p.lines)) {
        const l = find(r.lines, x.line_id);
        const q = integer(x.quantity);
        if (q > receivedPending(l)) fail("EXCEEDS_RETURN_APPROVED");
        const loc = location(s, ctx, x.location_id, ["RECEIVING"]);
        l.received += q;
        ids.push(addLot(s, ctx, r, l, q, loc, false, p).id);
      }
      s.receiving_ids.push(receiving);
      result.id = r.id;
      result.lot_ids = ids;
      break;
    }
    case "return.close": {
      requiredReason(p);
      const r = find(s.returns, p.return_id);
      for (const l of r.lines) l.cancelled += receivedPending(l);
      r.closed = true;
      result.id = r.id;
      break;
    }
    case "return.inspect": {
      const r = find(s.returns, p.return_id);
      inspect(s, ctx, r, p);
      result.id = r.id;
      break;
    }
    case "return.putaway": {
      const r = find(s.returns, p.return_id);
      putaway(s, ctx, r, p);
      result.id = r.id;
      break;
    }
    default:
      return false;
  }
  return true;
}
