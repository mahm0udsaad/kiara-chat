import "server-only";

import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { pageRowsByDay, rowsByIdChunks } from "@/lib/paged-rows";
import { serviceTimingOf } from "@/lib/service-timing";
import {
  OPERATIONS_TIME_ZONE,
  type OperationsReportInput,
  validateOperationsReportInput,
} from "@/lib/operations-report";
import type { RekazReservation } from "@/lib/reservations";

export type OrdersReportDay = {
  day: string;
  total: number;
  completed: number;
  notDone: number;
  active: number;
  cancelled: number;
  edited: number;
  revenue: number;
};

export type OrderProblemKind =
  | "late"
  | "service_overrun"
  | "missing_trip_cost"
  | "not_done";

export type OrderProblem = {
  orderId: string;
  customerName: string | null;
  customerPhone: string;
  driverName: string | null;
  arrivalAt: string;
  bookedServiceMinutes: number;
  actualServiceMinutes: number | null;
  lateMinutes: number;
  overrunMinutes: number;
  tripCost: number | null;
  completionNote: string | null;
  kinds: OrderProblemKind[];
};

export type OrderOutcomeAudit = {
  orderId: string;
  customerName: string | null;
  customerPhone: string;
  arrivalAt: string;
  completedAt: string;
  outcome: "done" | "not_done";
  note: string | null;
  specialistName: string | null;
};

/**
 * One order the report counted under «ملغاة», so the tile can say which.
 *
 * `cancelledIn` says where it was cancelled. In the app, the time and the
 * person come from the cancel event (a team member, the driver from the field
 * app, or the duplicate clean-up). Older team cancels have no event, because
 * its insert used to fail, so those fall back to the order's last update,
 * which `cancelDriverOrder` stamps with the same time and person.
 *
 * In Rekaz, the time comes from the sync's change log: the update or removal
 * that caught it, or, for a booking first seen already cancelled, the time it
 * was first seen (an upper bound). Null when the log has neither. Rekaz does
 * not say who cancelled.
 */
export type CancelledOrder = {
  key: string;
  /** The app order, when there is one, so the row can open it. */
  orderId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  arrivalAt: string;
  services: string[];
  cancelledIn: "app" | "rekaz";
  cancelledAt: string | null;
  /**
   * True when `cancelledAt` is only "no later than": the sync first saw the
   * booking already cancelled, so it was cancelled at or before that time.
   */
  cancelledAtIsUpperBound: boolean;
  cancelledBy: string | null;
  /** Who the order went out to. Null when it was never sent. */
  sentTo: { drivers: string[]; specialists: string[] } | null;
  /** Who Rekaz booked, for a visit that never reached anyone. */
  rekazProviders: string[];
};

export type DriverSettlement = {
  driverId: string;
  driverName: string;
  orders: number;
  recordedCosts: number;
  missingCosts: number;
  totalTripCost: number;
};

export type OrdersReport = {
  from: string;
  to: string;
  timeZone: typeof OPERATIONS_TIME_ZONE;
  generatedAt: string;
  totals: {
    total: number;
    completed: number;
    notDone: number;
    rekazDone: number;
    fieldCompleted: number;
    active: number;
    cancelled: number;
    edited: number;
    dispatched: number;
    completionRate: number;
    serviceRevenue: number;
    transportRevenue: number;
    refunded: number;
    totalRevenue: number;
    problemOrders: number;
    lateOrders: number;
    serviceOverruns: number;
    missingTripCosts: number;
    timedOrders: number;
    bookedServiceMinutes: number;
    actualServiceMinutes: number;
    serviceVarianceMinutes: number;
    tripCosts: number;
    netAfterTripCosts: number;
  };
  daily: OrdersReportDay[];
  problems: OrderProblem[];
  outcomes: OrderOutcomeAudit[];
  cancelledOrders: CancelledOrder[];
  driverSettlements: DriverSettlement[];
};

type ReservationRow = {
  source_id: string;
  source_order_id: string | null;
  arrival_at: string;
  status: string;
  removed_at: string | null;
  payload: RekazReservation;
};

type LocalOrderRow = {
  id: string;
  conversation_id: string;
  customer_phone: string;
  specialist_id: string | null;
  second_specialist_id: string | null;
  driver_id: string | null;
  return_driver_id: string | null;
  second_return_driver_id: string | null;
  trip_type: "one_way" | "round_trip";
  arrival_at: string;
  duration_minutes: number;
  price: number | null;
  return_price: number | null;
  second_return_price: number | null;
  status: string;
  sent_at: string | null;
  rekaz_source_id: string | null;
  /** The visit that carries this booking: same house, no trip of its own. */
  merged_into_order_id?: string | null;
  updated_at: string | null;
  updated_by: string | null;
};

type ProgressRow = {
  order_id: string;
  service_started_at: string | null;
  completed_at: string | null;
  completion_outcome: string | null;
  completion_note: string | null;
};
type ChangeRow = { source_id: string; change_type: string };
type CancelChangeRow = { source_id: string; change_type: string; changed_at: string };
type CancelEventRow = {
  aggregate_id: string;
  event_type: string;
  occurred_at: string;
  actor_team_member_id: string | null;
};

/** Events that mean "this app order was cancelled", and by what kind of actor. */
const CANCEL_EVENTS: Record<string, AppCancel["by"]> = {
  "driver_order.cancelled": "team",
  "field.cancelled_by_driver": "driver",
  "order.cancelled_as_duplicate": "system",
};

type AppCancel = { at: string; by: "team" | "driver" | "system"; teamMemberId: string | null };
type EditEventRow = { aggregate_id: string };
type NameRow = { id: string; full_name?: string | null; customer_name?: string | null };

type AggregateOrder = {
  key: string;
  day: string;
  reservationSourceIds: Set<string>;
  reservations: ReservationRow[];
  local: LocalOrderRow | null;
};

function boundary(day: string, time: string) {
  return `${day}T${time}:00+03:00`;
}

function dayOf(iso: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: OPERATIONS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function money(value: number) {
  return Math.round(value * 100) / 100;
}

export async function getOrdersReport(raw: OperationsReportInput): Promise<OrdersReport> {
  const input = validateOperationsReportInput(raw);
  const admin = getAdminSupabaseClient();
  const rangeStart = boundary(input.from, "00:00");
  const rangeEnd = boundary(input.to, "23:59");
  // A day at a time, paged: one request stops at 1,000 rows, and a month of
  // Rekaz bookings is ~1,300.
  const startMs = Date.parse(rangeStart);
  const endExclusiveMs = Date.parse(rangeEnd) + 1;
  const [reservations, locals] = await Promise.all([
    pageRowsByDay<ReservationRow>(startMs, endExclusiveMs, (sliceStart, sliceEnd, from, to) =>
      admin
        .from("rekaz_reservations")
        .select("source_id, source_order_id, arrival_at, status, removed_at, payload")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .gte("arrival_at", sliceStart)
        .lt("arrival_at", sliceEnd)
        .order("arrival_at")
        .order("source_id")
        .range(from, to)),
    pageRowsByDay<LocalOrderRow>(startMs, endExclusiveMs, (sliceStart, sliceEnd, from, to) =>
      admin
        .from("driver_orders")
        .select("id, conversation_id, customer_phone, specialist_id, second_specialist_id, driver_id, return_driver_id, second_return_driver_id, trip_type, arrival_at, duration_minutes, price, return_price, second_return_price, status, sent_at, rekaz_source_id, merged_into_order_id, updated_at, updated_by")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .gte("arrival_at", sliceStart)
        .lt("arrival_at", sliceEnd)
        .order("arrival_at")
        .order("id")
        .range(from, to)),
  ]);

  const localIds = locals.map((order) => order.id);
  const driverIds = [...new Set(locals.flatMap((order) => [
    order.driver_id,
    order.return_driver_id,
    order.second_return_driver_id,
  ]).filter((id): id is string => Boolean(id)))];
  const specialistIds = [...new Set(locals.flatMap((order) => [order.specialist_id, order.second_specialist_id]).filter((id): id is string => Boolean(id)))];
  const conversationIds = [...new Set(locals.map((order) => order.conversation_id).filter(Boolean))];
  // Every id list goes out in slices (see rowsByIdChunks): sent whole, a
  // month's orders made the URL too long and the report failed outright.
  const [progressRows, changeRows, editEventRows, driverRows, specialistRows, conversationRows] = await Promise.all([
    rowsByIdChunks<ProgressRow>(localIds, (ids) =>
      admin
        .from("field_order_progress")
        .select("order_id, service_started_at, completed_at, completion_outcome, completion_note")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("order_id", ids)),
    rowsByIdChunks<ChangeRow>(reservations.map((row) => row.source_id), (ids) =>
      admin
        .from("rekaz_changes")
        .select("source_id, change_type")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("source_id", ids)
        .in("change_type", ["updated", "removed", "restored"])),
    rowsByIdChunks<EditEventRow>(localIds, (ids) =>
      admin
        .from("operation_events")
        .select("aggregate_id")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .eq("aggregate_type", "driver_order")
        .in("aggregate_id", ids)
        .in("event_type", ["order.updated", "order.service_approved"])),
    rowsByIdChunks<NameRow>(driverIds, (ids) =>
      admin
        .from("drivers")
        .select("id, full_name")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("id", ids)),
    rowsByIdChunks<NameRow>(specialistIds, (ids) =>
      admin
        .from("specialists")
        .select("id, full_name")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("id", ids)),
    rowsByIdChunks<NameRow>(conversationIds, (ids) =>
      admin
        .from("conversations")
        .select("id, customer_name")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("id", ids)),
  ]);
  const progressByOrder = new Map(
    progressRows.map((row) => [row.order_id, row]),
  );
  // A joined booking's time belongs to the visit that carries it.
  const joinedMinutes = new Map<string, number>();
  for (const { merged_into_order_id: hostId, duration_minutes: minutes } of locals) {
    if (hostId) joinedMinutes.set(hostId, (joinedMinutes.get(hostId) ?? 0) + minutes);
  }
  const driverNames = new Map(
    driverRows.map((row) => [row.id, row.full_name ?? null]),
  );
  const specialistNames = new Map(
    specialistRows.map((row) => [row.id, row.full_name ?? null]),
  );
  const customerNames = new Map(
    conversationRows.map((row) => [row.id, row.customer_name ?? null]),
  );
  const changedSourceIds = new Set(
    changeRows.map((row) => row.source_id),
  );
  const editedLocalIds = new Set(
    editEventRows.map((row) => row.aggregate_id),
  );

  const grouped = new Map<string, AggregateOrder>();
  const keyBySource = new Map<string, string>();
  for (const row of reservations) {
    const key = `rekaz:${row.source_order_id || row.payload?.order?.id || row.source_id}`;
    keyBySource.set(row.source_id, key);
    const current = grouped.get(key) ?? {
      key,
      day: dayOf(row.arrival_at),
      reservationSourceIds: new Set<string>(),
      reservations: [],
      local: null,
    };
    current.reservationSourceIds.add(row.source_id);
    current.reservations.push(row);
    grouped.set(key, current);
  }
  for (const local of locals) {
    const linkedKey = local.rekaz_source_id ? keyBySource.get(local.rekaz_source_id) : null;
    const key = linkedKey ?? `local:${local.id}`;
    const current = grouped.get(key) ?? {
      key,
      day: dayOf(local.arrival_at),
      reservationSourceIds: new Set<string>(),
      reservations: [],
      local: null,
    };
    current.local = local;
    grouped.set(key, current);
  }

  const daily = new Map<string, OrdersReportDay>();
  let completed = 0;
  let notDone = 0;
  let rekazDone = 0;
  let fieldCompleted = 0;
  let active = 0;
  let cancelled = 0;
  let edited = 0;
  let dispatched = 0;
  let serviceRevenue = 0;
  let transportRevenue = 0;
  let refunded = 0;
  let lateOrders = 0;
  let serviceOverruns = 0;
  let missingTripCosts = 0;
  let timedOrders = 0;
  let bookedServiceMinutes = 0;
  let actualServiceMinutes = 0;
  let tripCosts = 0;
  const problems: OrderProblem[] = [];
  const outcomes: OrderOutcomeAudit[] = [];
  const cancelledGroups: Array<{ order: AggregateOrder; cancelledInApp: boolean }> = [];
  const settlements = new Map<string, DriverSettlement>();
  const now = Date.now();

  for (const order of grouped.values()) {
    const orderRecord = order.reservations.find((row) => row.payload?.order)?.payload.order ?? null;
    const orderStatus = orderRecord?.status || "";
    const allReservationsCancelled =
      order.reservations.length > 0 &&
      order.reservations.every((row) => row.status === "Cancelled" || Boolean(row.removed_at));
    const isCancelled =
      order.local?.status === "cancelled" || orderStatus === "Cancelled" || allReservationsCancelled;
    const progress = order.local ? progressByOrder.get(order.local.id) : undefined;
    const completionOutcome = progress?.completed_at
      ? progress.completion_outcome === "not_done"
        ? "not_done" as const
        : "done" as const
      : null;
    const isNotDone = !isCancelled && completionOutcome === "not_done";
    // A joined booking has no field steps. It is done when its visit is, but
    // the first customer's "not done" says nothing about this one.
    const hostId = order.local?.merged_into_order_id ?? null;
    const hostProgress = hostId ? progressByOrder.get(hostId) : undefined;
    const isFieldCompleted =
      !isCancelled &&
      !isNotDone &&
      (Boolean(progress?.completed_at) ||
        (Boolean(hostProgress?.completed_at) && hostProgress?.completion_outcome !== "not_done"));
    const isRekazDone =
      !isCancelled &&
      order.reservations.length > 0 &&
      order.reservations.filter((row) => row.status !== "Cancelled").every((row) => row.status === "Done");
    // A first-hand field report that the service was not performed overrides
    // Rekaz's commercial "Done" flag for operational auditing.
    const isCompleted = !isNotDone && (isFieldCompleted || isRekazDone);
    const isEdited =
      Boolean(order.local && editedLocalIds.has(order.local.id)) ||
      [...order.reservationSourceIds].some((id) => changedSourceIds.has(id));
    const isDispatched = Boolean(order.local?.sent_at || order.local?.status === "sent");
    const grossService = isCancelled
      ? 0
      : orderRecord
        ? Number(orderRecord.total) || 0
        : order.reservations.reduce((sum, row) => sum + (Number(row.payload?.amount) || 0), 0);
    const orderRefund = isCancelled ? 0 : Number(orderRecord?.refunded) || 0;
    const serviceNet = Math.max(0, grossService - orderRefund);
    const tripRevenue = isCancelled
      ? 0
      : (Number(order.local?.price) || 0) + (Number(order.local?.return_price) || 0);

    if (isCancelled) {
      cancelled += 1;
      cancelledGroups.push({ order, cancelledInApp: order.local?.status === "cancelled" });
    } else if (isCompleted) completed += 1;
    else if (isNotDone) notDone += 1;
    else active += 1;
    if (isRekazDone) rekazDone += 1;
    if (isFieldCompleted) fieldCompleted += 1;
    if (isEdited) edited += 1;
    if (isDispatched) dispatched += 1;
    serviceRevenue += serviceNet;
    transportRevenue += tripRevenue;
    refunded += orderRefund;

    // Timing, trips and problems are judged on the visit that carries it.
    if (order.local && !isCancelled && !hostId) {
      const local = order.local;
      const extraMinutes = joinedMinutes.get(local.id) ?? 0;
      if (progress?.completed_at && completionOutcome) {
        outcomes.push({
          orderId: local.id,
          customerName: customerNames.get(local.conversation_id) ?? null,
          customerPhone: local.customer_phone,
          arrivalAt: local.arrival_at,
          completedAt: progress.completed_at,
          outcome: completionOutcome,
          note: progress.completion_note?.trim() || null,
          specialistName: local.specialist_id
            ? specialistNames.get(local.specialist_id) ?? null
            : null,
        });
      }
      const serviceStart = progress?.service_started_at ? Date.parse(progress.service_started_at) : NaN;
      // Same rule as the specialist report: from her start tap she has her
      // booked services summed; the end tap is judged against that. "Actual"
      // is start tap to end tap (booking time when she never tapped start).
      const liveReservations = order.reservations.filter(
        (row) => row.status !== "Cancelled" && !row.removed_at && row.payload?.arrivalAt,
      );
      const timing = liveReservations.length
        ? serviceTimingOf(
            liveReservations
              .map((row) => row.payload.arrivalAt)
              .reduce((earliest, at) => (Date.parse(at) < Date.parse(earliest) ? at : earliest)),
            liveReservations.reduce(
              (sum, row) => sum + Math.max(Number(row.payload.durationMinutes) || 0, 0),
              extraMinutes,
            ),
            progress?.completed_at,
            progress?.service_started_at,
          )
        : serviceTimingOf(
            local.arrival_at,
            local.duration_minutes,
            progress?.completed_at,
            progress?.service_started_at,
          );
      const judgedTiming = timing && timing.verdict !== "unreliable" ? timing : null;
      const bookedMinutes = timing?.bookedMinutes ?? local.duration_minutes;
      const actualMinutes = judgedTiming ? judgedTiming.bookedMinutes + judgedTiming.varianceMinutes : null;
      const scheduledAt = Date.parse(local.arrival_at);
      const lateMinutes = Number.isFinite(serviceStart) && Number.isFinite(scheduledAt)
        ? Math.max(0, Math.round((serviceStart - scheduledAt) / 60_000))
        : !isCompleted && isDispatched && Number.isFinite(scheduledAt) && now > scheduledAt
          ? Math.round((now - scheduledAt) / 60_000)
          : 0;
      const overrunMinutes = judgedTiming ? Math.max(0, judgedTiming.varianceMinutes) : 0;
      const isLate = lateMinutes > 15;
      const isOverrun = judgedTiming?.verdict === "late";
      const missingOutboundCost = Boolean(local.driver_id && isDispatched && local.price == null);
      const missingReturnCost = Boolean(
        local.return_driver_id && isDispatched && local.return_price == null,
      );
      const missingSecondReturnCost = Boolean(
        local.second_return_driver_id && isDispatched && local.second_return_price == null,
      );
      const isMissingCost = missingOutboundCost || missingReturnCost || missingSecondReturnCost;

      if (actualMinutes != null) {
        timedOrders += 1;
        bookedServiceMinutes += bookedMinutes;
        actualServiceMinutes += actualMinutes;
      }
      if (isLate) lateOrders += 1;
      if (isOverrun) serviceOverruns += 1;
      if (missingOutboundCost) missingTripCosts += 1;
      if (missingReturnCost) missingTripCosts += 1;
      if (missingSecondReturnCost) missingTripCosts += 1;
      if (isDispatched && local.price != null) tripCosts += Number(local.price) || 0;
      if (isDispatched && local.return_price != null) tripCosts += Number(local.return_price) || 0;
      if (isDispatched && local.second_return_price != null) {
        tripCosts += Number(local.second_return_price) || 0;
      }

      const addSettlement = (driverId: string | null, cost: number | null) => {
        if (!driverId || !isDispatched) return;
        const current = settlements.get(driverId) ?? {
          driverId,
          driverName: driverNames.get(driverId) || "سائق غير مسمى",
          orders: 0,
          recordedCosts: 0,
          missingCosts: 0,
          totalTripCost: 0,
        };
        current.orders += 1;
        if (cost == null) current.missingCosts += 1;
        else {
          current.recordedCosts += 1;
          current.totalTripCost = money(current.totalTripCost + Number(cost));
        }
        settlements.set(driverId, current);
      };
      addSettlement(local.driver_id, local.price);
      addSettlement(local.return_driver_id, local.return_price);
      addSettlement(local.second_return_driver_id, local.second_return_price);

      const kinds: OrderProblemKind[] = [];
      if (isLate) kinds.push("late");
      if (isOverrun) kinds.push("service_overrun");
      if (isMissingCost) kinds.push("missing_trip_cost");
      if (isNotDone) kinds.push("not_done");
      if (kinds.length) {
        problems.push({
          orderId: local.id,
          customerName: customerNames.get(local.conversation_id) ?? null,
          customerPhone: local.customer_phone,
          driverName: [local.driver_id, local.return_driver_id, local.second_return_driver_id]
            .filter((id): id is string => Boolean(id))
            .map((id) => driverNames.get(id))
            .filter((name): name is string => Boolean(name))
            .join("، ") || null,
          arrivalAt: local.arrival_at,
          bookedServiceMinutes: bookedMinutes,
          actualServiceMinutes: actualMinutes,
          lateMinutes,
          overrunMinutes,
          tripCost:
            local.price == null && local.return_price == null
              ? null
              : (Number(local.price) || 0) + (Number(local.return_price) || 0),
          completionNote: progress?.completion_note?.trim() || null,
          kinds,
        });
      }
    }

    const day = daily.get(order.day) ?? {
      day: order.day,
      total: 0,
      completed: 0,
      notDone: 0,
      active: 0,
      cancelled: 0,
      edited: 0,
      revenue: 0,
    };
    day.total += 1;
    if (isCancelled) day.cancelled += 1;
    else if (isCompleted) day.completed += 1;
    else if (isNotDone) day.notDone += 1;
    else day.active += 1;
    if (isEdited) day.edited += 1;
    // Driver fares are costs, not sales. Daily revenue is service revenue
    // after refunds; the cost is shown separately in the owner settlement.
    day.revenue = money(day.revenue + serviceNet);
    daily.set(order.day, day);
  }

  const cancelledOrders = await describeCancelledOrders(admin, cancelledGroups, {
    customerNames,
    driverNames,
    specialistNames,
  });

  const total = grouped.size;
  return {
    from: input.from,
    to: input.to,
    timeZone: OPERATIONS_TIME_ZONE,
    generatedAt: new Date().toISOString(),
    totals: {
      total,
      completed,
      notDone,
      rekazDone,
      fieldCompleted,
      active,
      cancelled,
      edited,
      dispatched,
      completionRate: total - cancelled ? Math.round((completed / (total - cancelled)) * 100) : 0,
      serviceRevenue: money(serviceRevenue),
      transportRevenue: money(transportRevenue),
      refunded: money(refunded),
      totalRevenue: money(serviceRevenue + transportRevenue),
      problemOrders: problems.length,
      lateOrders,
      serviceOverruns,
      missingTripCosts,
      timedOrders,
      bookedServiceMinutes,
      actualServiceMinutes,
      serviceVarianceMinutes: actualServiceMinutes - bookedServiceMinutes,
      tripCosts: money(tripCosts),
      netAfterTripCosts: money(serviceRevenue - tripCosts),
    },
    daily: [...daily.values()].sort((a, b) => b.day.localeCompare(a.day)),
    problems: problems.sort((a, b) =>
      Number(b.kinds.includes("late")) - Number(a.kinds.includes("late")) ||
      b.lateMinutes - a.lateMinutes ||
      b.arrivalAt.localeCompare(a.arrivalAt),
    ),
    outcomes: outcomes.sort((a, b) => b.completedAt.localeCompare(a.completedAt)),
    cancelledOrders,
    driverSettlements: [...settlements.values()].sort((a, b) =>
      b.totalTripCost - a.totalTripCost || a.driverName.localeCompare(b.driverName, "ar"),
    ),
  };
}

/**
 * Turn the cancelled groups into rows the «ملغاة» tile can list. Two small
 * extra reads, both only for cancelled orders: who cancelled in the app, and
 * when Rekaz's change log saw a booking cancelled or removed.
 */
async function describeCancelledOrders(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  groups: Array<{ order: AggregateOrder; cancelledInApp: boolean }>,
  names: {
    customerNames: Map<string, string | null>;
    driverNames: Map<string, string | null>;
    specialistNames: Map<string, string | null>;
  },
): Promise<CancelledOrder[]> {
  if (!groups.length) return [];
  const appCancelledIds = groups
    .filter((group) => group.cancelledInApp && group.order.local)
    .map((group) => group.order.local!.id);
  const rekazSourceIds = [
    ...new Set(
      groups
        .filter((group) => !group.cancelledInApp)
        .flatMap((group) => [...group.order.reservationSourceIds]),
    ),
  ];
  const [eventsResult, teamResult, changesResult] = await Promise.all([
    appCancelledIds.length
      ? admin
          .from("operation_events")
          .select("aggregate_id, event_type, occurred_at, actor_team_member_id")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .eq("aggregate_type", "driver_order")
          .in("aggregate_id", appCancelledIds)
          .in("event_type", Object.keys(CANCEL_EVENTS))
      : Promise.resolve({ data: [], error: null }),
    // The whole team is a handful of rows; reading it avoids a second round
    // trip just to name whoever the events and orders point at.
    appCancelledIds.length
      ? admin
          .from("team_members")
          .select("id, full_name")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
      : Promise.resolve({ data: [], error: null }),
    rekazSourceIds.length
      ? admin
          .from("rekaz_changes")
          .select("source_id, change_type, changed_at")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .in("source_id", rekazSourceIds)
          // An update or removal dates the cancel. A booking cancelled before
          // the sync ever saw it live arrives as "added" already cancelled,
          // which only bounds the cancel from above.
          .or(
            "change_type.eq.removed,and(change_type.in.(updated,added),or(next_payload->>status.eq.Cancelled,next_payload->order->>status.eq.Cancelled))",
          )
      : Promise.resolve({ data: [], error: null }),
  ]);
  // These only name and date the rows. If one fails, the list still shows
  // which orders were cancelled rather than taking the whole report down.
  for (const result of [eventsResult, teamResult, changesResult]) {
    if (result.error) console.error("Cancelled orders lookup failed", result.error);
  }
  const teamNames = new Map(
    ((teamResult.error ? [] : teamResult.data ?? []) as NameRow[]).map((row) => [row.id, row.full_name ?? null]),
  );
  const appCancels = new Map<string, AppCancel>();
  for (const row of (eventsResult.error ? [] : eventsResult.data ?? []) as CancelEventRow[]) {
    const seen = appCancels.get(row.aggregate_id);
    if (seen && seen.at >= row.occurred_at) continue;
    appCancels.set(row.aggregate_id, {
      at: row.occurred_at,
      by: CANCEL_EVENTS[row.event_type] ?? "team",
      teamMemberId: row.actor_team_member_id,
    });
  }
  const rekazCancelledAt = new Map<string, RekazCancelTime>();
  for (const row of (changesResult.error ? [] : changesResult.data ?? []) as CancelChangeRow[]) {
    const candidate = { at: row.changed_at, upperBound: row.change_type === "added" };
    const seen = rekazCancelledAt.get(row.source_id);
    // A recorded update/removal beats "first seen cancelled"; among equals,
    // the latest wins (a booking can be cancelled, restored and cancelled).
    const better = !seen ||
      (seen.upperBound && !candidate.upperBound) ||
      (seen.upperBound === candidate.upperBound && candidate.at > seen.at);
    if (better) rekazCancelledAt.set(row.source_id, candidate);
  }
  return buildCancelledOrders(groups, { ...names, teamNames, appCancels, rekazCancelledAt });
}

type RekazCancelTime = { at: string; upperBound: boolean };

/** Pure part of {@link describeCancelledOrders}, kept separate for tests. */
export function buildCancelledOrders(
  groups: Array<{ order: AggregateOrder; cancelledInApp: boolean }>,
  lookups: {
    customerNames: Map<string, string | null>;
    driverNames: Map<string, string | null>;
    specialistNames: Map<string, string | null>;
    teamNames: Map<string, string | null>;
    appCancels: Map<string, AppCancel>;
    rekazCancelledAt: Map<string, RekazCancelTime>;
  },
): CancelledOrder[] {
  const nameList = (ids: Array<string | null | undefined>, from: Map<string, string | null>) =>
    [...new Set(
      ids
        .filter((id): id is string => Boolean(id))
        .map((id) => from.get(id))
        .filter((name): name is string => Boolean(name)),
    )];

  const rows = groups.map(({ order, cancelledInApp }): CancelledOrder => {
    const local = order.local;
    const reservations = [...order.reservations].sort((a, b) => a.arrival_at.localeCompare(b.arrival_at));
    const first = reservations[0]?.payload;
    const sent = Boolean(local && (local.sent_at || local.status === "sent"));
    // The visit is cancelled once its last service is, so the latest time
    // across its bookings is the one that counts.
    const rekazTimes = reservations
      .map((row): RekazCancelTime | null =>
        lookups.rekazCancelledAt.get(row.source_id) ??
        (row.removed_at ? { at: row.removed_at, upperBound: false } : null))
      .filter((time): time is RekazCancelTime => Boolean(time));
    const appCancel = cancelledInApp && local ? lookups.appCancels.get(local.id) : undefined;
    const appCancelledBy = !cancelledInApp || !local
      ? null
      : appCancel?.by === "driver"
        ? `السائق${local.driver_id && lookups.driverNames.get(local.driver_id) ? ` ${lookups.driverNames.get(local.driver_id)}` : ""}`
        : appCancel?.by === "system"
          ? "تلقائيًا (طلب مكرر)"
          : appCancel
            ? appCancel.teamMemberId ? lookups.teamNames.get(appCancel.teamMemberId) ?? null : null
            : local.updated_by ? lookups.teamNames.get(local.updated_by) ?? null : null;
    const rekazTime = rekazTimes.length
      ? rekazTimes.reduce((latest, time) => (time.at > latest.at ? time : latest))
      : null;
    return {
      key: order.key,
      orderId: local?.id ?? null,
      customerName:
        (local ? lookups.customerNames.get(local.conversation_id) : null) ||
        first?.customerName?.trim() ||
        null,
      customerPhone: local?.customer_phone || first?.customerPhone || null,
      arrivalAt: local?.arrival_at ?? reservations[0]?.arrival_at ?? "",
      services: [...new Set(reservations.map((row) => row.payload?.service).filter((name): name is string => Boolean(name)))],
      cancelledIn: cancelledInApp ? "app" : "rekaz",
      cancelledAt: cancelledInApp
        ? appCancel?.at ?? local?.updated_at ?? null
        : rekazTime?.at ?? null,
      cancelledAtIsUpperBound: !cancelledInApp && Boolean(rekazTime?.upperBound),
      cancelledBy: appCancelledBy,
      sentTo: sent && local
        ? {
            drivers: nameList([local.driver_id, local.return_driver_id], lookups.driverNames),
            specialists: nameList([local.specialist_id, local.second_specialist_id], lookups.specialistNames),
          }
        : null,
      rekazProviders: [...new Set(reservations.flatMap((row) => row.payload?.providers ?? []).map((name) => name.trim()).filter(Boolean))],
    };
  });
  return rows.sort((a, b) => a.arrivalAt.localeCompare(b.arrivalAt));
}
