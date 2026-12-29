import type { Line, Lot, Order, Pick, WorkflowContext, WorkflowState } from "./types";
import {
  change,
  fail,
  find,
  integer,
  location,
  locked,
  makeLine,
  manager,
  mutableVersion,
  orderNeed,
  releaseReservation,
  requiredReason,
  rows,
  stock,
  sum,
  text,
  uniqueIds,
  uuid,
} from "./engine-primitives";

/** Handles outbound order, reservation, picking, packing, shipment, and delivery commands. */
export function applyOutboundCommand(
  s: WorkflowState,
  command: string,
  p: Record<string, unknown>,
  ctx: WorkflowContext,
  result: Record<string, unknown>,
): boolean {
  switch (command) {
    case "order.create": {
      if (p.original_order_id) find(s.orders, p.original_order_id);
      if (p.original_return_id) find(s.returns, p.original_return_id);
      const lines = rows(p.lines, 100).map((x) => makeLine(x, ctx));
      uniqueIds(lines);
      if (p.external_id && s.orders.some((o) => o.external_id === p.external_id)) fail("EXTERNAL_ID_CONFLICT");
      const o: Order = {
        id: ctx.id(),
        ...(p.external_id ? { external_id: text(p.external_id) } : {}),
        ...(p.original_order_id ? { original_order_id: uuid(p.original_order_id) } : {}),
        ...(p.original_return_id ? { original_return_id: uuid(p.original_return_id) } : {}),
        version: 1,
        lines,
        reservations: [],
        picks: [],
        delivery: p.delivery ?? {},
        ...(p.due_at ? { due_at: text(p.due_at) } : {}),
        created_at: ctx.now,
      };
      s.orders.push(o);
      result.id = o.id;
      break;
    }
    case "order.update": {
      const o = find(s.orders, p.order_id);
      mutableVersion(o, p);
      if (p.lines !== undefined) {
        const started =
          o.reservations.length > 0 || o.picks.length > 0 || o.lines.some((l) => l.cancelled > 0 || l.shipped > 0);
        for (const x of rows(p.lines, 100)) {
          const l = find(o.lines, x.id);
          if (l.item_id !== x.item_id) fail("IMMUTABLE_ITEM");
          const q = integer(x.quantity);
          if (started && q !== l.quantity) fail(q < l.quantity ? "USE_CANCELLATION" : "CREATE_LINKED_ORDER");
          l.quantity = q;
        }
      }
      if (p.delivery !== undefined) o.delivery = structuredClone(p.delivery);
      if (p.due_at !== undefined) o.due_at = text(p.due_at);
      o.version++;
      result.id = o.id;
      break;
    }
    case "order.reserve": {
      const o = find(s.orders, p.order_id);
      mutableVersion(o, p);
      if (typeof p.partial !== "boolean") fail("PARTIAL_CHOICE_REQUIRED", 400);
      const requested = p.lines === undefined ? undefined : rows(p.lines);
      let allocated = 0;
      const add = (line: Line, loc: string, q: number) => {
        if (q <= 0) return;
        location(s, ctx, loc, ["STORAGE"]);
        if (s.location_blocks.some((b) => b.location_id === loc)) fail("LOCATION_BLOCKED");
        const st = stock(s, line.item_id, loc);
        if (st.S - st.R < q) fail("INSUFFICIENT_STOCK");
        if (orderNeed(o, line) < q) fail("EXCEEDS_ORDER_REMAINING");
        const r = {
          id: ctx.id(),
          line_id: line.id,
          item_id: line.item_id,
          location_id: loc,
          quantity: q,
          picked: 0,
          reserved_at: ctx.now,
        };
        o.reservations.push(r);
        change(s, ctx, line.item_id, loc, "R", q, p);
        allocated++;
      };
      if (requested) {
        for (const x of requested) {
          const l = find(o.lines, x.line_id);
          const loc = location(s, ctx, x.location_id, ["STORAGE"]);
          add(l, loc, integer(x.quantity));
        }
      } else {
        for (const l of o.lines) {
          let need = orderNeed(o, l);
          for (const st of s.stock
            .filter((x) => x.item_id === l.item_id)
            .sort((a, b) => {
              const ar = ctx.locations.find((x) => x.id === a.location_id);
              const br = ctx.locations.find((x) => x.id === b.location_id);
              return (
                (ar?.priority ?? 100) - (br?.priority ?? 100) ||
                (ar?.code ?? a.location_id).localeCompare(br?.code ?? b.location_id)
              );
            })) {
            const ref = ctx.locations.find((x) => x.id === st.location_id);
            if (
              locked(s, st.location_id) ||
              s.location_blocks.some((b) => b.location_id === st.location_id) ||
              !ref?.active ||
              (ref.kind && ref.kind !== "STORAGE")
            )
              continue;
            const q = Math.min(need, st.S - st.R);
            if (q > 0) {
              add(l, st.location_id, q);
              need -= q;
            }
          }
          if (need > 0 && !p.partial) fail("INSUFFICIENT_STOCK");
        }
      }
      if (allocated > 20) fail("SPLIT_REQUIRED", 400);
      if (!p.partial && o.lines.some((l) => orderNeed(o, l) > 0)) fail("INSUFFICIENT_STOCK");
      if (!allocated) fail("INSUFFICIENT_STOCK");
      o.version++;
      result.id = o.id;
      break;
    }
    case "order.release": {
      const o = find(s.orders, p.order_id);
      for (const x of rows(p.lines)) releaseReservation(s, ctx, o, x.reservation_id, integer(x.quantity), p);
      o.version++;
      result.id = o.id;
      break;
    }
    case "order.shortage": {
      const o = find(s.orders, p.order_id);
      requiredReason(p);
      for (const x of rows(p.lines)) {
        const r = find(o.reservations, x.reservation_id);
        const q = integer(x.quantity);
        releaseReservation(s, ctx, o, r.id, q, p);
        if (!s.location_blocks.some((b) => b.location_id === r.location_id))
          s.location_blocks.push({
            location_id: r.location_id,
            reason: requiredReason(p),
            blocked_at: ctx.now,
            request_id: ctx.request_id,
          });
      }
      o.version++;
      result.id = o.id;
      break;
    }
    case "order.pick": {
      const o = find(s.orders, p.order_id);
      mutableVersion(o, p);
      const ids: string[] = [];
      for (const x of rows(p.lines)) {
        const r = find(o.reservations, x.reservation_id);
        const q = integer(x.quantity);
        if (q > r.quantity) fail("EXCEEDS_RESERVED");
        location(s, ctx, r.location_id);
        const to = location(s, ctx, x.location_id, ["STAGING", "SHIPPING"]);
        if (x.scanned_item_id !== undefined && x.scanned_item_id !== r.item_id) fail("WRONG_ITEM_SCAN");
        if (x.scanned_location_id !== undefined && x.scanned_location_id !== r.location_id) fail("WRONG_LOCATION_SCAN");
        r.quantity -= q;
        r.picked += q;
        change(s, ctx, r.item_id, r.location_id, "R", -q, p);
        change(s, ctx, r.item_id, r.location_id, "S", -q, p);
        change(s, ctx, r.item_id, to, "P", q, p);
        const pick: Pick = {
          id: ctx.id(),
          reservation_id: r.id,
          line_id: r.line_id,
          item_id: r.item_id,
          location_id: to,
          quantity: q,
          active: q,
          packed: 0,
          shipped: 0,
          damaged: 0,
          returned: 0,
          cancel_pending: 0,
        };
        o.picks.push(pick);
        ids.push(pick.id);
      }
      o.version++;
      result.id = o.id;
      result.pick_ids = ids;
      break;
    }
    case "order.cancel": {
      const o = find(s.orders, p.order_id);
      requiredReason(p);
      mutableVersion(o, p);
      for (const x of rows(p.lines)) {
        const l = find(o.lines, x.line_id);
        let q = integer(x.quantity);
        const picks = o.picks.filter((z) => z.line_id === l.id);
        if (q > l.quantity - l.cancelled - l.shipped - sum(picks, (z) => z.cancel_pending)) fail("EXCEEDS_CANCELLABLE");
        let immediate = Math.min(q, Math.max(0, orderNeed(o, l)));
        l.cancelled += immediate;
        q -= immediate;
        for (const r of o.reservations.filter((z) => z.line_id === l.id)) {
          const n = Math.min(q, r.quantity);
          if (n) {
            releaseReservation(s, ctx, o, r.id, n, p);
            l.cancelled += n;
            q -= n;
          }
        }
        for (const pick of picks) {
          const n = Math.min(q, pick.active - pick.cancel_pending);
          pick.cancel_pending += n;
          q -= n;
        }
        if (q) fail("EXCEEDS_CANCELLABLE");
      }
      o.version++;
      result.id = o.id;
      break;
    }
    case "order.return_picked": {
      const o = find(s.orders, p.order_id);
      requiredReason(p);
      for (const x of rows(p.lines)) {
        const pick = find(o.picks, x.pick_id);
        const q = integer(x.quantity);
        if (q > pick.cancel_pending || q > pick.active) fail("CANCELLATION_REQUIRED");
        if (pick.packed > 0) fail("UNPACK_REQUIRED");
        location(s, ctx, pick.location_id);
        if (!["normal", "hold"].includes(String(x.outcome))) fail("INVALID_OUTCOME", 400);
        const loc = location(s, ctx, x.location_id, x.outcome === "hold" ? ["HOLD"] : ["STORAGE"]);
        change(s, ctx, pick.item_id, pick.location_id, "P", -q, p);
        change(s, ctx, pick.item_id, loc, x.outcome === "hold" ? "B" : "S", q, p);
        if (x.outcome === "hold") {
          const lot: Lot = {
            id: ctx.id(),
            line_id: pick.line_id,
            item_id: pick.item_id,
            location_id: loc,
            quantity: q,
            pending: 0,
            normal: 0,
            hold: q,
            putaway: 0,
            overage: false,
            approved: 0,
            released: 0,
            received_by: ctx.actor.id,
            origin_order_id: o.id,
          };
          s.holds.push(lot);
          result.lot_ids = [...((result.lot_ids as string[]) ?? []), lot.id];
        }
        pick.active -= q;
        pick.returned += q;
        pick.cancel_pending -= q;
        find(o.lines, pick.line_id).cancelled += q;
      }
      o.version++;
      result.id = o.id;
      break;
    }
    case "order.damage": {
      manager(ctx);
      const o = find(s.orders, p.order_id);
      requiredReason(p);
      for (const x of rows(p.lines)) {
        const pick = find(o.picks, x.pick_id);
        const q = integer(x.quantity);
        if (pick.packed > 0) fail("UNPACK_REQUIRED");
        if (q > pick.active - pick.cancel_pending) fail("EXCEEDS_PICKED");
        location(s, ctx, pick.location_id);
        const loc = location(s, ctx, x.location_id, ["HOLD"]);
        change(s, ctx, pick.item_id, pick.location_id, "P", -q, p);
        change(s, ctx, pick.item_id, loc, "B", q, p);
        const lot: Lot = {
          id: ctx.id(),
          line_id: pick.line_id,
          item_id: pick.item_id,
          location_id: loc,
          quantity: q,
          pending: 0,
          normal: 0,
          hold: q,
          putaway: 0,
          overage: false,
          approved: 0,
          released: 0,
          received_by: ctx.actor.id,
          origin_order_id: o.id,
        };
        s.holds.push(lot);
        result.lot_ids = [...((result.lot_ids as string[]) ?? []), lot.id];
        pick.active -= q;
        pick.damaged += q;
      }
      o.version++;
      result.id = o.id;
      break;
    }
    case "package.create": {
      const o = find(s.orders, p.order_id);
      const grouped = new Map<string, number>();
      for (const x of rows(p.lines, 100)) {
        const id = uuid(x.pick_id);
        grouped.set(id, (grouped.get(id) ?? 0) + integer(x.quantity));
      }
      const ls = [...grouped].map(([pick_id, quantity]) => ({ pick_id, quantity }));
      if (ls.length > 20) fail("SPLIT_REQUIRED", 400);
      for (const x of ls) {
        const pick = find(o.picks, x.pick_id);
        if (x.quantity > pick.active - pick.packed - pick.cancel_pending) fail("EXCEEDS_PACKABLE");
        location(s, ctx, pick.location_id);
        pick.packed += x.quantity;
      }
      const pack = {
        id: ctx.id(),
        order_id: o.id,
        status: "complete" as const,
        ...(p.weight_grams === undefined ? {} : { weight_grams: integer(p.weight_grams) }),
        lines: ls,
        delivery: p.delivery ?? structuredClone(o.delivery),
        created_at: ctx.now,
      };
      s.packages.push(pack);
      o.version++;
      result.id = pack.id;
      break;
    }
    case "package.unpack": {
      requiredReason(p);
      const pack = find(s.packages, p.package_id);
      if (pack.status !== "complete") fail("INVALID_PACKAGE_STATE");
      const o = find(s.orders, pack.order_id);
      for (const x of pack.lines) find(o.picks, x.pick_id).packed -= x.quantity;
      pack.status = "unpacked";
      o.version++;
      result.id = pack.id;
      break;
    }
    case "shipment.create": {
      if (
        !Array.isArray(p.package_ids) ||
        !p.package_ids.length ||
        p.package_ids.length > 20 ||
        new Set(p.package_ids).size !== p.package_ids.length
      )
        fail("INVALID_PACKAGES", 400);
      const packs = p.package_ids.map((x) => find(s.packages, x));
      if (sum(packs, (x) => x.lines.length) > 20) fail("SPLIT_REQUIRED", 400);
      const id = ctx.id();
      const sl = [];
      for (const pack of packs) {
        if (pack.status !== "complete") fail("INVALID_PACKAGE_STATE");
        const o = find(s.orders, pack.order_id);
        for (const x of pack.lines) {
          const pick = find(o.picks, x.pick_id);
          if (pick.cancel_pending > 0) fail("CANCELLATION_PENDING");
          if (pick.active < x.quantity || pick.packed < x.quantity) fail("EXCEEDS_SHIPPABLE");
          location(s, ctx, pick.location_id);
          change(s, ctx, pick.item_id, pick.location_id, "P", -x.quantity, p);
          pick.active -= x.quantity;
          pick.packed -= x.quantity;
          pick.shipped += x.quantity;
          find(o.lines, pick.line_id).shipped += x.quantity;
          sl.push({
            id: ctx.id(),
            order_id: o.id,
            order_line_id: pick.line_id,
            pick_id: pick.id,
            item_id: pick.item_id,
            quantity: x.quantity,
          });
        }
        pack.status = "shipped";
        o.version++;
      }
      s.shipments.push({
        id,
        package_ids: p.package_ids as string[],
        lines: sl,
        status: "handed_over",
        revision: 0,
        handover_by: text(p.handover_by),
        carrier: text(p.carrier),
        handed_over_at: ctx.now,
        delivery: packs.map((x) => structuredClone(x.delivery)),
        events: [],
      });
      result.id = id;
      break;
    }
    case "shipment.delivery": {
      const sh = find(s.shipments, p.shipment_id);
      const revision = integer(p.revision);
      if (revision !== sh.revision + 1) fail(revision <= sh.revision ? "STALE_REVISION" : "REVISION_DEPENDENCY");
      const status = text(p.status);
      if (!["in_transit", "delivered", "failed", "lost"].includes(status)) fail("INVALID_DELIVERY_STATUS", 400);
      if (["delivered", "lost"].includes(sh.status)) fail("TERMINAL_DELIVERY");
      if (sh.status === "failed" && status === "in_transit" && !p.reason) fail("DELIVERY_CORRECTION_REASON_REQUIRED");
      const previous_status = sh.status,
        previous_revision = sh.revision;
      sh.status = status;
      sh.revision = revision;
      sh.events.push({
        status,
        revision,
        previous_status,
        previous_revision,
        correction: false,
        operation: "record",
        actor_id: ctx.actor.id,
        request_id: ctx.request_id,
        reason: typeof p.reason === "string" ? p.reason : "",
        at: ctx.now,
      });
      result.id = sh.id;
      break;
    }
    case "shipment.delivery.correct": {
      manager(ctx);
      const sh = find(s.shipments, p.shipment_id);
      const previous_revision = integer(p.previous_revision, true);
      const revision = integer(p.revision);
      if (previous_revision !== sh.revision || revision !== sh.revision + 1) fail("VERSION_CONFLICT");
      const status = text(p.status);
      if (!["handed_over", "in_transit", "delivered", "failed", "lost"].includes(status))
        fail("INVALID_DELIVERY_STATUS", 400);
      const reason = requiredReason(p);
      const previous_status = sh.status;
      sh.status = status;
      sh.revision = revision;
      sh.events.push({
        status,
        revision,
        previous_status,
        previous_revision,
        correction: true,
        operation: "correction",
        actor_id: ctx.actor.id,
        request_id: ctx.request_id,
        reason,
        at: ctx.now,
      });
      result.id = sh.id;
      break;
    }
    default:
      return false;
  }
  return true;
}
