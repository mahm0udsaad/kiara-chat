import {
  DEFAULT_GRACE_MINUTES,
  driverTripSteps,
  SPECIALIST_LEAD_MINUTES,
  summarizeDriverSteps,
  type DriverLateness,
  type DriverTripSteps,
} from "@/lib/driver-steps";
import { workHoursOf, type WorkHoursSummary } from "./work-span";
import { tapLocationsFor } from "@/lib/tap-locations";
import {
  averageFieldLegs,
  fieldLegsOf,
  type FieldLegAverage,
} from "@/lib/field-timings";
import {
  SERVICE_TOLERANCE_MINUTES,
  serviceTimingOf,
  summarizeServiceTimings,
  type ServiceTiming,
  type SpecialistServiceTiming,
} from "@/lib/service-timing";
import {
  returnRideOf,
  returnWaitOf,
  summarizeReturnWaits,
  type ReturnRide,
  type ReturnWait,
  type ReturnWaitSummary,
} from "@/lib/return-pickup";
import { pageRowsByDay } from "@/lib/paged-rows";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { isLateClassification } from "@/lib/punctuality-core";
import { districtKm, legKm, summarizeDriverDistance, type DriverDistance } from "@/lib/trip-distance";
import type { RekazReservation } from "@/lib/reservations";

export const OPERATIONS_TIME_ZONE = "Asia/Riyadh";

export type OperationsRole = "specialist" | "driver";
export type OperationsSource = "rekaz" | "whatsapp";

export type OperationsPerson = {
  id: string;
  name: string;
  isActive: boolean;
  source: "roster" | "rekaz";
  assignedCount: number;
  completedCount: number;
  scheduledMinutes: number;
  completedMinutes: number;
  /** A driver's two arrival steps over the range; null for specialists. */
  lateness: DriverLateness | null;
  /** How long specialists waited for this driver to take them home; null for specialists. */
  returnWait: ReturnWaitSummary | null;
  /** A specialist's timed services against their booked length; null for drivers. */
  serviceTiming: SpecialistServiceTiming | null;
  /** Kilometres from the orders' distance bands; null for specialists. */
  distance: DriverDistance | null;
  /** A specialist's day from first service start to last service end; null for drivers. */
  workHours: WorkHoursSummary | null;
};

export type OperationsEvent = {
  id: string;
  visitKey: string;
  source: OperationsSource;
  sourceLabel: "حجز ركاز" | "طلب واتساب";
  orderId: string | null;
  personIds: string[];
  arrivalAt: string;
  endsAt: string;
  durationMinutes: number;
  customerName: string;
  customerPhone: string;
  service: string;
  status: string;
  completed: boolean;
  completedAt: string | null;
  /** Manually recorded driver trip fee for the operational order. */
  tripCost: number | null;
  /**
   * Kilometres of this driver leg, from the order's distance band: twice the
   * band when one driver does the round trip. Null without a band, and on
   * specialists' events.
   */
  tripKm: number | null;
  punctualityClassification: string | null;
  lateReasonCode: string | null;
  lateReasonNote: string | null;
  /** Which leg of the visit a driver's event is; null for specialists. */
  driverLeg: "outbound" | "return" | null;
  /**
   * «وصلت للأخصائية» and «وصلت للعميلة» against their due times. Only on a
   * dispatched outbound leg: the return driver confirms neither step.
   */
  driverSteps: DriverTripSteps | null;
  /**
   * The specialists this driver leg takes home and how long each waited after
   * her service ended. Empty before the service ends, on a leg that takes
   * nobody home, and on specialists' events.
   */
  returnWaits: ReturnWait[];
  /**
   * The visit's service as timed by the specialist, on her events only. One
   * value per order: every service row of a multi-service visit carries it.
   */
  serviceTiming: ServiceTiming | null;
};

export type OperationsReport = {
  from: string;
  to: string;
  startTime: string;
  endTime: string;
  timeZone: typeof OPERATIONS_TIME_ZONE;
  generatedAt: string;
  people: Record<OperationsRole, OperationsPerson[]>;
  events: Record<OperationsRole, OperationsEvent[]>;
  /**
   * How long each leg of a visit took, averaged over the range. Empty until
   * some visit in it confirmed both ends of at least one leg.
   */
  timings: FieldLegAverage[];
  /**
   * How much of the field work was confirmed with a real position, over the
   * same range. The denominator is steps confirmed, not steps possible: a
   * visit still in progress is not counted against anyone.
   */
  locationEvidence: {
    verifiedSteps: number;
    exceptionSteps: number;
    unrecordedSteps: number;
    /** Percent of confirmed steps carrying a device fix, 0 when none. */
    verifiedPercent: number;
  };
  punctuality: {
    onTime: number;
    driverLateToSpecialist: number;
    specialistDelayedDeparture: number;
    driverTripLateToClient: number;
    uncertain: number;
    missingReason: number;
  };
  /** What `driverSteps` was judged against, so the screens can say so. */
  driverStepRules: {
    specialistLeadMinutes: number;
    graceMinutes: number;
    /** Allowed wait for the return driver; null when none is set, so none is late. */
    returnWaitMinutes: number | null;
  };
  serviceToleranceMinutes: number;
};

type RosterRow = { id: string; full_name: string; is_active: boolean };
type OrderRow = {
  id: string;
  status: string;
  sent_at: string | null;
  specialist_id: string | null;
  second_specialist_id: string | null;
  driver_id: string | null;
  return_driver_id: string | null;
  second_return_driver_id: string | null;
  trip_type: "one_way" | "round_trip";
  arrival_at: string;
  duration_minutes: number;
  customer_phone: string;
  rekaz_source_id: string | null;
  /** The visit that carries this booking: same house, no trip of its own. */
  merged_into_order_id?: string | null;
  price: number | null;
  return_price: number | null;
  second_return_price: number | null;
  district_id: string | null;
};
type ProgressRow = {
  order_id: string;
  driver_confirmed_at: string | null;
  driver_arrived_at: string | null;
  specialist_pickup_at: string | null;
  driver_client_arrived_at: string | null;
  service_started_at: string | null;
  completed_at: string | null;
  driver_returned_at: string | null;
  /** Absent until `20261219150000_specialist_return_pickup` has run. */
  specialist_return_pickup_at?: string | null;
  second_specialist_return_pickup_at?: string | null;
  driver_return_arrived_at?: string | null;
  second_driver_return_arrived_at?: string | null;
};
type ReservationRow = {
  source_id: string;
  status: string;
  payload: RekazReservation;
};

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_KEY = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_RANGE_DAYS = 31;

export type OperationsReportInput = {
  from: string;
  to: string;
  startTime?: string;
  endTime?: string;
};

export class OperationsReportInputError extends Error {}

function boundary(day: string, time: string): string {
  return `${day}T${time}:00+03:00`;
}

export function validateOperationsReportInput(input: OperationsReportInput) {
  // A whole day by default: evening bookings (a 10:50 PM visit on 2 Oct) fell
  // outside 08:00–22:00 and their trips never reached the driver's report.
  const startTime = input.startTime ?? "00:00";
  const endTime = input.endTime ?? "23:59";
  if (!DAY_KEY.test(input.from) || !DAY_KEY.test(input.to)) {
    throw new OperationsReportInputError("from and to must be YYYY-MM-DD");
  }
  if (!TIME_KEY.test(startTime) || !TIME_KEY.test(endTime) || endTime <= startTime) {
    throw new OperationsReportInputError("startTime and endTime must be a valid increasing range");
  }
  const fromMs = new Date(boundary(input.from, "00:00")).getTime();
  const toMs = new Date(boundary(input.to, "23:59")).getTime();
  if (
    !Number.isFinite(fromMs) ||
    !Number.isFinite(toMs) ||
    toMs < fromMs ||
    toMs - fromMs > MAX_RANGE_DAYS * 24 * 60 * 60 * 1_000
  ) {
    throw new OperationsReportInputError("الفترة غير صحيحة أو أطول من 31 يوماً. اختاري فترة أقصر.");
  }
  return { from: input.from, to: input.to, startTime, endTime };
}

const normalizeName = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("ar");
const virtualId = (name: string) => `rekaz:${encodeURIComponent(normalizeName(name))}`;

function dateKey(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: OPERATIONS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function minuteOfDay(iso: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: OPERATIONS_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

const timeToMinutes = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
};

function overlapsWindow(arrivalAt: string, durationMinutes: number, start: number, end: number) {
  const eventStart = minuteOfDay(arrivalAt);
  const eventEnd = eventStart + Math.max(durationMinutes, 1);
  return eventStart < end && eventEnd > start;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function visitKeyOf(reservation: RekazReservation): string {
  const order = reservation.order?.id?.trim();
  return order
    ? `rekaz:${dateKey(reservation.arrivalAt)}:${order}`
    : `rekaz:${reservation.id}`;
}

function buildPeople(
  roster: RosterRow[],
  extraNames: string[],
): { people: OperationsPerson[]; idByName: Map<string, string> } {
  const idByName = new Map<string, string>();
  const people: OperationsPerson[] = roster.map((person) => {
    idByName.set(normalizeName(person.full_name), person.id);
    return {
      id: person.id,
      name: person.full_name,
      isActive: person.is_active,
      source: "roster" as const,
      assignedCount: 0,
      completedCount: 0,
      scheduledMinutes: 0,
      completedMinutes: 0,
      lateness: null,
      returnWait: null,
      workHours: null,
      serviceTiming: null,
      distance: null,
    };
  });
  for (const name of extraNames) {
    const normalized = normalizeName(name);
    if (!normalized || idByName.has(normalized)) continue;
    const id = virtualId(name);
    idByName.set(normalized, id);
    people.push({
      id,
      name: name.trim(),
      isActive: true,
      source: "rekaz",
      assignedCount: 0,
      completedCount: 0,
      scheduledMinutes: 0,
      completedMinutes: 0,
      lateness: null,
      returnWait: null,
      workHours: null,
      serviceTiming: null,
      distance: null,
    });
  }
  return { people, idByName };
}

function addMetrics(people: OperationsPerson[], events: OperationsEvent[]) {
  const byId = new Map(people.map((person) => [person.id, person]));
  const assigned = new Map<string, Set<string>>();
  const completed = new Map<string, Set<string>>();
  for (const event of events) {
    for (const personId of event.personIds) {
      const person = byId.get(personId);
      if (!person) continue;
      const assignedVisits = assigned.get(personId) ?? new Set<string>();
      assignedVisits.add(event.visitKey);
      assigned.set(personId, assignedVisits);
      person.scheduledMinutes += event.durationMinutes;
      if (event.completed) {
        const completedVisits = completed.get(personId) ?? new Set<string>();
        completedVisits.add(event.visitKey);
        completed.set(personId, completedVisits);
        person.completedMinutes += event.durationMinutes;
      }
    }
  }
  for (const person of people) {
    person.assignedCount = assigned.get(person.id)?.size ?? 0;
    person.completedCount = completed.get(person.id)?.size ?? 0;
  }
  people.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (a.assignedCount !== b.assignedCount) return b.assignedCount - a.assignedCount;
    return a.name.localeCompare(b.name, "ar");
  });
}

/** A specialist's end taps judged once per visit, however many services it held. */
function specialistServiceTiming(events: OperationsEvent[], personId: string): SpecialistServiceTiming {
  const byVisit = new Map<string, ServiceTiming>();
  for (const event of events) {
    if (event.serviceTiming && event.personIds.includes(personId)) {
      byVisit.set(event.visitKey, event.serviceTiming);
    }
  }
  return summarizeServiceTimings([...byVisit.values()]);
}

export async function getOperationsReport(raw: OperationsReportInput): Promise<OperationsReport> {
  const input = validateOperationsReportInput(raw);
  const admin = getAdminSupabaseClient();
  const rangeStart = boundary(input.from, "00:00");
  const rangeEnd = boundary(input.to, "23:59");
  // Every source is read in full. PostgREST stops at 1,000 rows a request, and
  // the progress and checkpoint tables used to be read whole for the tenant:
  // past 1,000 rows the newest trips silently lost their taps and finished
  // trips showed as «لم يكتمل · لم يضغط» (يحيى, 24 Oct 2026). A month of
  // Rekaz bookings is over 1,000 rows too, so the range reads are paged.
  const startMs = Date.parse(rangeStart);
  const endExclusiveMs = Date.parse(rangeEnd) + 60_000;
  const settle = async <T,>(work: Promise<T[]>) => {
    try {
      return { data: await work, error: null };
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
    }
  };
  const [
    reservationsResult,
    ordersResult,
    specialistsResult,
    driversResult,
    punctualitySettingsResult,
    districtsResult,
  ] =
    await Promise.all([
      settle(pageRowsByDay(startMs, endExclusiveMs, (sliceStart, sliceEnd, from, to) =>
        admin
          .from("rekaz_reservations")
          .select("source_id, status, payload")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .is("removed_at", null)
          .neq("status", "Cancelled")
          .gte("arrival_at", sliceStart)
          .lt("arrival_at", sliceEnd)
          .order("arrival_at")
          .order("source_id")
          .range(from, to))),
      settle(pageRowsByDay(startMs, endExclusiveMs, (sliceStart, sliceEnd, from, to) =>
        admin
          .from("driver_orders")
          .select("id, status, sent_at, specialist_id, second_specialist_id, driver_id, return_driver_id, second_return_driver_id, trip_type, arrival_at, duration_minutes, customer_phone, rekaz_source_id, merged_into_order_id, price, return_price, second_return_price, district_id")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .gte("arrival_at", sliceStart)
          .lt("arrival_at", sliceEnd)
          .order("arrival_at")
          .order("id")
          .range(from, to))),
      admin
        .from("specialists")
        .select("id, full_name, is_active")
        .eq("restaurant_id", KIARA_RESTAURANT_ID),
      admin
        .from("drivers")
        .select("id, full_name, is_active")
        .eq("restaurant_id", KIARA_RESTAURANT_ID),
      admin
        .from("punctuality_settings")
        // Every column, so a database without the newest setting still answers.
        .select("*")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .maybeSingle(),
      // Archived bands too: an order keeps the band it was priced with.
      admin
        .from("districts")
        .select("id, name")
        .eq("restaurant_id", KIARA_RESTAURANT_ID),
    ]);

  // Only the range's orders, a chunk of ids at a time to keep URLs short.
  const rangeIds = ((ordersResult.data ?? []) as { id: string }[]).map((order) => order.id);
  const byOrderIds = <T,>(load: (ids: string[]) => PromiseLike<{ data: unknown; error: { message: string } | null }>) =>
    settle((async () => {
      const chunks: string[][] = [];
      for (let at = 0; at < rangeIds.length; at += 150) chunks.push(rangeIds.slice(at, at + 150));
      const pages = await Promise.all(chunks.map(async (ids) => {
        const result = await load(ids);
        if (result.error) throw new Error(result.error.message);
        return (result.data ?? []) as T[];
      }));
      return pages.flat();
    })());
  const [progressResult, checkpointsResult, punctualityResult] = await Promise.all([
    byOrderIds((ids) =>
      admin
        .from("field_order_progress")
        // Every column, so the report survives a database that has not run the
        // newest step's migration yet.
        .select("*")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("order_id", ids)),
    byOrderIds((ids) =>
      admin
        .from("field_location_checkpoints")
        .select("order_id, action, source")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("order_id", ids)),
    byOrderIds((ids) =>
      admin
        .from("order_punctuality")
        .select("order_id, classification, late_reason_code, late_reason_note, planned_specialist_arrival_at, driver_orders!inner(status)")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .neq("driver_orders.status", "cancelled")
        .in("order_id", ids)),
  ]);

  for (const result of [reservationsResult, ordersResult, progressResult, checkpointsResult, specialistsResult, driversResult, districtsResult]) {
    if (result.error) throw new Error(result.error.message);
  }

  const reservations = (reservationsResult.data ?? []) as unknown as ReservationRow[];
  const orders = (ordersResult.data ?? []) as unknown as OrderRow[];
  const progress = (progressResult.data ?? []) as unknown as ProgressRow[];
  const specialists = (specialistsResult.data ?? []) as unknown as RosterRow[];
  const drivers = (driversResult.data ?? []) as unknown as RosterRow[];
  const bandKmByDistrict = new Map(
    ((districtsResult.data ?? []) as { id: string; name: string }[]).map((row) => [row.id, districtKm(row.name)]),
  );
  const bandKmOf = (order: OrderRow) =>
    order.district_id ? bandKmByDistrict.get(order.district_id) ?? null : null;
  const rangeOrderIds = new Set(orders.map((order) => order.id));
  const punctualityRows = ((punctualityResult.data ?? []) as unknown as {
    order_id: string; classification: string; late_reason_code: string | null; late_reason_note: string | null;
    planned_specialist_arrival_at: string | null;
  }[]).filter((row) => rangeOrderIds.has(row.order_id));
  const punctualityByOrder = new Map(punctualityRows.map((row) => [row.order_id, row]));
  const punctualityFields = (orderId: string | null) => {
    const row = orderId ? punctualityByOrder.get(orderId) : null;
    return {
      punctualityClassification: row?.classification ?? null,
      lateReasonCode: row?.late_reason_code ?? null,
      lateReasonNote: row?.late_reason_note ?? null,
    };
  };
  const graceMinutes = Number(
    (punctualitySettingsResult.data as { grace_minutes?: number } | null)?.grace_minutes ??
      DEFAULT_GRACE_MINUTES,
  );
  // Null stays null: with no limit set the report shows waits, not lateness.
  const returnWaitMinutes =
    (punctualitySettingsResult.data as { return_wait_minutes?: number | null } | null)
      ?.return_wait_minutes ?? null;
  const nowMs = Date.now();
  const startMinute = timeToMinutes(input.startTime);
  const endMinute = timeToMinutes(input.endTime);

  const specialistNames = unique(
    reservations.flatMap((row) => row.payload?.providers ?? []).filter(Boolean),
  );
  const specialistPeople = buildPeople(specialists, specialistNames);
  const driverPeople = buildPeople(drivers, []);
  const orderBySource = new Map<string, OrderRow>();
  for (const order of orders) if (order.rekaz_source_id) orderBySource.set(order.rekaz_source_id, order);
  const progressByOrder = new Map(progress.map((row) => [row.order_id, row]));
  const completedAtByOrder = new Map(progress.map((row) => [row.order_id, row.completed_at]));
  // A joined booking is finished when the visit that carries it is, and its
  // time counts toward that visit. It has no timing of its own.
  const joinedMinutes = new Map<string, number>();
  for (const order of orders) {
    const hostId = order.merged_into_order_id;
    if (!hostId) continue;
    joinedMinutes.set(hostId, (joinedMinutes.get(hostId) ?? 0) + order.duration_minutes);
    completedAtByOrder.set(order.id, completedAtByOrder.get(hostId) ?? null);
  }
  // Only the orders inside the range: a progress row is fetched for every
  // order ever, and averaging all of them would answer a question about this
  // week with last quarter's numbers.
  const sentAtByOrder = new Map(orders.map((order) => [order.id, order.sent_at]));
  // Confirmed steps in range, and how many carried a device fix. Counted from
  // the progress row rather than the checkpoints, so a step confirmed with no
  // checkpoint at all is visible as unrecorded instead of silently absent.
  const checkpoints = (checkpointsResult.data ?? []) as unknown as {
    order_id: string;
    action: string;
    source: string;
  }[];
  const checkpointSource = new Map(
    checkpoints
      .filter((row) => sentAtByOrder.has(row.order_id))
      .map((row) => [`${row.order_id}:${row.action}`, row.source]),
  );
  const STEP_ACTIONS: [keyof ProgressRow, string][] = [
    ["driver_confirmed_at", "confirm_ride"],
    ["driver_arrived_at", "driver_arrived"],
    ["specialist_pickup_at", "confirm_pickup"],
    ["driver_client_arrived_at", "driver_client_arrived"],
    ["service_started_at", "start_service"],
    ["completed_at", "complete_order"],
    ["driver_returned_at", "driver_return"],
  ];
  let verifiedSteps = 0;
  let exceptionSteps = 0;
  let unrecordedSteps = 0;
  for (const row of progress) {
    if (!sentAtByOrder.has(row.order_id)) continue;
    for (const [column, action] of STEP_ACTIONS) {
      if (!row[column]) continue;
      const source = checkpointSource.get(`${row.order_id}:${action}`);
      if (source === "device") verifiedSteps += 1;
      else if (source === "manual_exception") exceptionSteps += 1;
      else unrecordedSteps += 1;
    }
  }
  const confirmedSteps = verifiedSteps + exceptionSteps + unrecordedSteps;

  const timings = averageFieldLegs(
    progress
      .filter((row) => sentAtByOrder.has(row.order_id))
      .map((row) =>
        fieldLegsOf(
          {
            driverConfirmedAt: row.driver_confirmed_at,
            driverArrivedAt: row.driver_arrived_at,
            specialistPickupAt: row.specialist_pickup_at,
            driverClientArrivedAt: row.driver_client_arrived_at,
            serviceStartedAt: row.service_started_at,
            completedAt: row.completed_at,
            completionOutcome: row.completed_at ? "done" : null,
            completionNote: null,
            driverReturnedAt: row.driver_returned_at,
            specialistReturnPickupAt: row.specialist_return_pickup_at ?? null,
            secondSpecialistReturnPickupAt: row.second_specialist_return_pickup_at ?? null,
            driverReturnArrivedAt: row.driver_return_arrived_at ?? null,
            secondDriverReturnArrivedAt: row.second_driver_return_arrived_at ?? null,
            lastActivityAt: "",
            lastReminderAt: null,
            version: 0,
          },
          sentAtByOrder.get(row.order_id) ?? null,
        ),
      ),
  );
  // Expected end = her «بدء الخدمة» tap (the booking time without one) plus
  // every booked service's duration, added up; judged against her
  // «إنهاء الخدمة» tap.
  const timingOfOrder = (order: OrderRow | undefined, bookedAt?: string, bookedMinutes?: number) => {
    if (!order || order.merged_into_order_id) return null;
    return serviceTimingOf(
      bookedAt ?? order.arrival_at,
      // Without Rekaz rows, the order's own duration already includes them.
      bookedMinutes === undefined
        ? order.duration_minutes
        : bookedMinutes + (joinedMinutes.get(order.id) ?? 0),
      progressByOrder.get(order.id)?.completed_at,
      progressByOrder.get(order.id)?.service_started_at,
    );
  };
  const claimedOrders = new Set<string>();
  const specialistEvents: OperationsEvent[] = [];
  const reservationsByVisit = new Map<string, ReservationRow[]>();

  for (const row of reservations) {
    if (!row.payload?.arrivalAt || !overlapsWindow(row.payload.arrivalAt, row.payload.durationMinutes, startMinute, endMinute)) continue;
    const key = visitKeyOf(row.payload);
    const group = reservationsByVisit.get(key) ?? [];
    group.push(row);
    reservationsByVisit.set(key, group);
  }

  for (const [visitKey, group] of reservationsByVisit) {
    const linkedOrder = group.map((row) => orderBySource.get(row.source_id)).find(Boolean);
    if (linkedOrder) claimedOrders.add(linkedOrder.id);
    const completedAt = linkedOrder ? completedAtByOrder.get(linkedOrder.id) ?? null : null;
    // A Rekaz visit's booking time is its first service; its length is the
    // services' durations summed, as booked.
    const visitStart = group
      .map((row) => row.payload.arrivalAt)
      .reduce((earliest, at) => (Date.parse(at) < Date.parse(earliest) ? at : earliest));
    const visitMinutes = group.reduce(
      (sum, row) => sum + Math.max(Number(row.payload.durationMinutes) || 0, 0),
      0,
    );
    const serviceTiming = timingOfOrder(linkedOrder, visitStart, visitMinutes);
    for (const row of group) {
      const reservation = row.payload;
      const completed = linkedOrder ? Boolean(completedAt) : row.status === "Done" || reservation.status === "Done";
      const personIds = unique(
        reservation.providers
          .map((name) => specialistPeople.idByName.get(normalizeName(name)))
          .filter((id): id is string => Boolean(id)),
      );
      if (!personIds.length) continue;
      const durationMinutes = Math.max(Number(reservation.durationMinutes) || 0, 0);
      specialistEvents.push({
        id: `rekaz:${row.source_id}`,
        visitKey,
        source: "rekaz",
        sourceLabel: "حجز ركاز",
        orderId: linkedOrder?.id ?? null,
        personIds,
        arrivalAt: reservation.arrivalAt,
        endsAt: new Date(new Date(reservation.arrivalAt).getTime() + durationMinutes * 60_000).toISOString(),
        durationMinutes,
        customerName: reservation.customerName,
        customerPhone: reservation.customerPhone,
        service: reservation.service,
        status: reservation.status || row.status,
        completed,
        completedAt,
        tripCost: linkedOrder?.price == null ? null : Number(linkedOrder.price),
        tripKm: null,
        ...punctualityFields(linkedOrder?.id ?? null),
        driverLeg: null,
        driverSteps: null,
        returnWaits: [],
        serviceTiming,
      });
    }
  }

  for (const order of orders) {
    if (claimedOrders.has(order.id) || !overlapsWindow(order.arrival_at, order.duration_minutes, startMinute, endMinute)) continue;
    const completedAt = completedAtByOrder.get(order.id) ?? null;
    if (order.specialist_id) {
      specialistEvents.push({
        id: `order:specialist:${order.id}`,
        visitKey: `order:${order.id}`,
        source: "whatsapp",
        sourceLabel: "طلب واتساب",
        orderId: order.id,
        personIds: [order.specialist_id],
        arrivalAt: order.arrival_at,
        endsAt: new Date(new Date(order.arrival_at).getTime() + order.duration_minutes * 60_000).toISOString(),
        durationMinutes: order.duration_minutes,
        customerName: "",
        customerPhone: order.customer_phone,
        service: "طلب خدمة",
        status: completedAt ? "Done" : "Scheduled",
        completed: Boolean(completedAt),
        completedAt,
        tripCost: order.price == null ? null : Number(order.price),
        tripKm: null,
        ...punctualityFields(order.id),
        driverLeg: null,
        driverSteps: null,
        returnWaits: [],
        serviceTiming: timingOfOrder(order),
      });
    }
  }

  const specialistNameById = new Map(specialists.map((person) => [person.id, person.full_name]));
  /** The specialists one of an order's driver assignments takes home, and their waits. */
  const returnWaitsOf = (order: OrderRow, assignment: ReturnRide["assignment"]): ReturnWait[] => {
    const row = progressByOrder.get(order.id);
    return [
      { slot: "first" as const, id: order.specialist_id, at: row?.specialist_return_pickup_at },
      { slot: "second" as const, id: order.second_specialist_id, at: row?.second_specialist_return_pickup_at },
    ].flatMap(({ slot, id, at }) => {
      if (!id || returnRideOf(order, slot)?.assignment !== assignment) return [];
      const wait = returnWaitOf({
        specialistId: id,
        specialistName: specialistNameById.get(id) ?? null,
        completedAt: row?.completed_at ?? null,
        pickedUpAt: at ?? null,
        allowedMinutes: returnWaitMinutes,
        nowMs,
      });
      return wait ? [wait] : [];
    });
  };
  const driverEvents: OperationsEvent[] = [];
  for (const order of orders) {
    // A cancelled order is not a trip the driver has: listing it would read
    // as one he never finished, with two steps he never confirmed.
    if (
      order.status === "cancelled" ||
      (!order.driver_id && !order.return_driver_id && !order.second_return_driver_id) ||
      !overlapsWindow(order.arrival_at, order.duration_minutes, startMinute, endMinute)
    ) continue;
    const linked = reservationsByVisit.size
      ? [...reservationsByVisit.entries()].find(([, rows]) => rows.some((row) => row.source_id === order.rekaz_source_id))
      : undefined;
    const rows = linked?.[1] ?? [];
    const arrivals = rows.map((row) => new Date(row.payload.arrivalAt).getTime()).filter(Number.isFinite);
    const ends = rows
      .map((row) => new Date(row.payload.arrivalAt).getTime() + Math.max(row.payload.durationMinutes, 0) * 60_000)
      .filter(Number.isFinite);
    const arrivalAt = arrivals.length ? new Date(Math.min(...arrivals)).toISOString() : order.arrival_at;
    const durationMinutes = arrivals.length
      ? Math.max(0, Math.round((Math.max(...ends) - Math.min(...arrivals)) / 60_000))
      : order.duration_minutes;
    const orderProgress = progressByOrder.get(order.id);
    const outboundCompletedAt = order.trip_type === "one_way"
      ? orderProgress?.driver_client_arrived_at ?? null
      : orderProgress?.driver_returned_at ?? null;
    const returnCompletedAt = orderProgress?.driver_returned_at ?? null;
    const first = rows[0]?.payload;
    // A driver's trip is one leg of one order. Keying it by the Rekaz visit
    // folded a round trip's two legs, and two orders on one Rekaz visit, into a
    // single trip in both the counts and the trip log, so drivers' own tallies
    // ran ahead of the report.
    const common = {
      source: first ? "rekaz" as const : "whatsapp" as const,
      sourceLabel: first ? "حجز ركاز" as const : "طلب واتساب" as const,
      orderId: order.id,
      arrivalAt,
      endsAt: new Date(new Date(arrivalAt).getTime() + durationMinutes * 60_000).toISOString(),
      durationMinutes,
      customerName: first?.customerName ?? "",
      customerPhone: first?.customerPhone ?? order.customer_phone,
      ...punctualityFields(order.id),
    };
    if (order.driver_id) {
      driverEvents.push({
        ...common,
        id: `order:driver:outbound:${order.id}`,
        visitKey: `driver:outbound:${order.id}`,
        personIds: [order.driver_id],
        service: rows.length
          ? unique(rows.map((row) => row.payload.service).filter(Boolean)).join("، ")
          : "مشوار الذهاب للعميلة",
        status: outboundCompletedAt ? "Done" : "Scheduled",
        completed: Boolean(outboundCompletedAt),
        completedAt: outboundCompletedAt,
        tripCost: order.price == null ? null : Number(order.price),
        tripKm: legKm(bandKmOf(order), order.trip_type, "outbound"),
        driverLeg: "outbound",
        returnWaits: returnWaitsOf(order, "outbound"),
        serviceTiming: null,
        // Judged against the time the driver was sent, and only once he was
        // sent: an order still waiting for dispatch owes nobody a step.
        driverSteps: order.sent_at
          ? driverTripSteps({
              arrivalAt: order.arrival_at,
              plannedSpecialistAt:
                punctualityByOrder.get(order.id)?.planned_specialist_arrival_at ?? null,
              driverArrivedAt: orderProgress?.driver_arrived_at ?? null,
              driverClientArrivedAt: orderProgress?.driver_client_arrived_at ?? null,
              graceMinutes,
              nowMs,
            })
          : null,
      });
    }
    if (order.return_driver_id) {
      driverEvents.push({
        ...common,
        id: `order:driver:return:${order.id}`,
        visitKey: `driver:return:${order.id}`,
        personIds: [order.return_driver_id],
        service: "عودة الأخصائية من منزل العميلة",
        status: returnCompletedAt ? "Done" : "Scheduled",
        completed: Boolean(returnCompletedAt),
        completedAt: returnCompletedAt,
        tripCost: order.return_price == null ? null : Number(order.return_price),
        tripKm: legKm(bandKmOf(order), order.trip_type, "return"),
        driverLeg: "return",
        driverSteps: null,
        returnWaits: returnWaitsOf(order, "return"),
        serviceTiming: null,
      });
    }
    if (order.second_return_driver_id) {
      driverEvents.push({
        ...common,
        id: `order:driver:second-return:${order.id}`,
        visitKey: `driver:second-return:${order.id}`,
        personIds: [order.second_return_driver_id],
        service: "عودة الأخصائية الثانية من منزل العميلة",
        status: returnCompletedAt ? "Done" : "Scheduled",
        completed: Boolean(returnCompletedAt),
        completedAt: returnCompletedAt,
        tripCost: order.second_return_price == null ? null : Number(order.second_return_price),
        tripKm: legKm(bandKmOf(order), order.trip_type, "return"),
        driverLeg: "return",
        driverSteps: null,
        returnWaits: returnWaitsOf(order, "second_return"),
        serviceTiming: null,
      });
    }
  }

  // Where each arrival tap was made, from the trip GPS. Best effort: a report
  // that cannot load positions still answers, just without them.
  const outboundSteps = driverEvents.flatMap((event) =>
    event.orderId && event.driverSteps ? [{ orderId: event.orderId, steps: event.driverSteps }] : [],
  );
  try {
    const located = await tapLocationsFor(
      outboundSteps.map(({ orderId, steps }) => ({
        orderId,
        specialistAt: steps.specialist.at,
        clientAt: steps.client.at,
      })),
    );
    for (const { orderId, steps } of outboundSteps) {
      const found = located.get(orderId);
      steps.specialist.location = found?.specialist ?? null;
      steps.client.location = found?.client ?? null;
    }
  } catch (error) {
    console.warn("[operations-report] tap locations unavailable", error);
  }

  addMetrics(specialistPeople.people, specialistEvents);
  addMetrics(driverPeople.people, driverEvents);
  for (const person of driverPeople.people) {
    person.lateness = summarizeDriverSteps(
      driverEvents.flatMap((event) =>
        event.driverSteps && event.personIds.includes(person.id) ? [event.driverSteps] : [],
      ),
    );
    person.returnWait = summarizeReturnWaits(
      driverEvents.flatMap((event) => (event.personIds.includes(person.id) ? event.returnWaits : [])),
      returnWaitMinutes,
    );
    person.distance = summarizeDriverDistance(
      driverEvents.filter((event) => event.personIds.includes(person.id)),
    );
  }
  for (const person of specialistPeople.people) {
    person.serviceTiming = specialistServiceTiming(specialistEvents, person.id);
    person.workHours = workHoursOf(specialistEvents, person.id);
  }
  const byArrival = (a: OperationsEvent, b: OperationsEvent) => a.arrivalAt.localeCompare(b.arrivalAt);

  return {
    ...input,
    timeZone: OPERATIONS_TIME_ZONE,
    generatedAt: new Date().toISOString(),
    people: { specialist: specialistPeople.people, driver: driverPeople.people },
    events: { specialist: specialistEvents.sort(byArrival), driver: driverEvents.sort(byArrival) },
    timings,
    locationEvidence: {
      verifiedSteps,
      exceptionSteps,
      unrecordedSteps,
      verifiedPercent: confirmedSteps
        ? Math.round((verifiedSteps / confirmedSteps) * 100)
        : 0,
    },
    punctuality: {
      onTime: punctualityRows.filter((row) => row.classification === "on_time").length,
      driverLateToSpecialist: punctualityRows.filter((row) => row.classification === "driver_late_to_specialist").length,
      specialistDelayedDeparture: punctualityRows.filter((row) => row.classification === "specialist_delayed_departure").length,
      driverTripLateToClient: punctualityRows.filter((row) => row.classification === "driver_trip_late_to_client").length,
      uncertain: punctualityRows.filter((row) => row.classification === "uncertain").length,
      missingReason: punctualityRows.filter((row) => isLateClassification(row.classification) && !row.late_reason_code).length,
    },
    driverStepRules: { specialistLeadMinutes: SPECIALIST_LEAD_MINUTES, graceMinutes, returnWaitMinutes },
    serviceToleranceMinutes: SERVICE_TOLERANCE_MINUTES,
  };
}
