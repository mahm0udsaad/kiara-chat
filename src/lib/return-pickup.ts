/**
 * How long a specialist waited for the driver who takes her home: from the end
 * of the service to her «لقد ركبت مع السواق» tap.
 *
 * The driver's own «إنهاء الرحلة والعودة» cannot answer this. Most drivers press
 * it within a minute of the service ending, so it says nothing about when they
 * reached her. Her tap is evidence only: no completion, revenue or driver step
 * waits for it, and a missing one means "not recorded", never "late".
 *
 * Pure and import-free, so the field API, the reports and the tests share it.
 */

/**
 * The tap is offered, and accepted, for this long after the service ends. One
 * made later was forgotten and would read as a wait that never happened — the
 * same three hours after which the service report stops trusting an end tap.
 * Mirrored in `kiara_command_confirm_return_pickup`.
 */
export const RETURN_PICKUP_WINDOW_MINUTES = 180;

type ReturnRideOrder = {
  trip_type: "one_way" | "round_trip";
  driver_id: string | null;
  return_driver_id?: string | null;
  second_return_driver_id?: string | null;
};

export type ReturnRide = {
  driverId: string;
  /** Which of the order's driver assignments takes her home. */
  assignment: "outbound" | "return" | "second_return";
};

/** Who takes this specialist home; null when nobody does (one way, no return driver). */
export function returnRideOf(
  order: ReturnRideOrder,
  specialist: "first" | "second",
): ReturnRide | null {
  if (specialist === "second" && order.second_return_driver_id) {
    return { driverId: order.second_return_driver_id, assignment: "second_return" };
  }
  if (order.return_driver_id) {
    return { driverId: order.return_driver_id, assignment: "return" };
  }
  return order.trip_type === "round_trip" && order.driver_id
    ? { driverId: order.driver_id, assignment: "outbound" }
    : null;
}

/** Whether her tap can still be made. */
export function returnPickupOpen(
  completedAt: string | null,
  pickedUpAt: string | null,
  nowMs: number,
): boolean {
  if (!completedAt || pickedUpAt) return false;
  const endedMs = Date.parse(completedAt);
  return (
    Number.isFinite(endedMs) && nowMs - endedMs <= RETURN_PICKUP_WINDOW_MINUTES * 60_000
  );
}

/**
 * A service that started this long ago and was never closed no longer takes
 * the driver's «رجعت للأخصائية». Mirrored in `kiara_command_driver_return_arrived`.
 */
export const RETURN_ARRIVAL_OPEN_SERVICE_HOURS = 12;

/**
 * Whether the return driver's «رجعت للأخصائية» can still be made: from the
 * start of the service (he may be waiting outside before she finishes) until
 * the same window her own tap has after the end.
 */
export function returnArrivalOpen(
  serviceStartedAt: string | null,
  completedAt: string | null,
  arrivedAt: string | null,
  nowMs: number,
): boolean {
  if (!serviceStartedAt || arrivedAt) return false;
  const startedMs = Date.parse(serviceStartedAt);
  if (!Number.isFinite(startedMs)) return false;
  if (completedAt) {
    const endedMs = Date.parse(completedAt);
    return Number.isFinite(endedMs) && nowMs - endedMs <= RETURN_PICKUP_WINDOW_MINUTES * 60_000;
  }
  return nowMs - startedMs <= RETURN_ARRIVAL_OPEN_SERVICE_HOURS * 3_600_000;
}

export type ReturnWaitStatus =
  | "on_time"
  | "late"
  /** Tapped, but no allowed wait has been set to judge it by. */
  | "recorded"
  /** The service ended recently and she has not tapped yet. */
  | "waiting"
  /** Never tapped: unknown, and never counted against the driver. */
  | "missing";

export type ReturnWait = {
  specialistId: string;
  specialistName: string | null;
  serviceEndedAt: string;
  pickedUpAt: string | null;
  waitMinutes: number | null;
  status: ReturnWaitStatus;
};

/** One specialist's wait; null until the service has ended. */
export function returnWaitOf(input: {
  specialistId: string;
  specialistName: string | null;
  completedAt: string | null;
  pickedUpAt: string | null;
  /** Minutes she may wait before the driver is late; null when none is set. */
  allowedMinutes: number | null;
  nowMs: number;
}): ReturnWait | null {
  const endedMs = input.completedAt ? Date.parse(input.completedAt) : NaN;
  if (!input.completedAt || !Number.isFinite(endedMs)) return null;
  const pickedMs = input.pickedUpAt ? Date.parse(input.pickedUpAt) : NaN;
  const base = {
    specialistId: input.specialistId,
    specialistName: input.specialistName,
    serviceEndedAt: input.completedAt,
  };
  if (!Number.isFinite(pickedMs)) {
    return {
      ...base,
      pickedUpAt: null,
      waitMinutes: null,
      status: returnPickupOpen(input.completedAt, null, input.nowMs) ? "waiting" : "missing",
    };
  }
  // Whole minutes, like the driver's other steps.
  const waitMinutes = Math.max(0, Math.floor((pickedMs - endedMs) / 60_000));
  return {
    ...base,
    pickedUpAt: input.pickedUpAt,
    waitMinutes,
    status:
      input.allowedMinutes === null
        ? "recorded"
        : waitMinutes > input.allowedMinutes
          ? "late"
          : "on_time",
  };
}

export type ReturnWaitSummary = {
  /** Return rides whose specialist made the tap. */
  recorded: number;
  /** Rides with no tap: unknown, shown apart and never as lateness. */
  missing: number;
  /** Of the recorded ones; null while no allowed wait is set. */
  late: number | null;
  medianWaitMinutes: number | null;
  longestWaitMinutes: number | null;
};

export function summarizeReturnWaits(
  waits: ReturnWait[],
  allowedMinutes: number | null,
): ReturnWaitSummary {
  const minutes = waits
    .flatMap((wait) => (wait.waitMinutes === null ? [] : [wait.waitMinutes]))
    .sort((a, b) => a - b);
  const middle = minutes.length >> 1;
  return {
    recorded: minutes.length,
    missing: waits.filter((wait) => wait.status === "missing").length,
    late: allowedMinutes === null ? null : waits.filter((wait) => wait.status === "late").length,
    medianWaitMinutes: !minutes.length
      ? null
      : minutes.length % 2
        ? minutes[middle]!
        : Math.round((minutes[middle - 1]! + minutes[middle]!) / 2),
    longestWaitMinutes: minutes.at(-1) ?? null,
  };
}
