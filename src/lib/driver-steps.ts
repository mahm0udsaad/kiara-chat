/**
 * A driver's trip judged at the two moments he confirms himself: «وصلت
 * للأخصائية» and «وصلت للعميلة».
 *
 * The routed punctuality plan would be the better yardstick, but it needs a
 * pin for the specialist's pickup point and one for the client, and most trips
 * have neither. The two confirmations are on nearly every trip, so the report
 * measures those against times that always exist:
 *
 *   at the client      the booking time itself, with no grace. This is the
 *                      driver's lateness as the owner measures it.
 *   at the specialist  the plan's time when there is a plan, otherwise a fixed
 *                      lead before the appointment. Kept for context; the
 *                      mobile report no longer counts it as lateness.
 *
 * A confirmation is the driver's own tap, not a position. A step he taps long
 * after the fact reads as late by that long, which is why the summary reports
 * the median delay rather than the average: one tap made the next morning
 * would otherwise speak for the whole month.
 */

import { summarizeTapLocations, type TapLocationSummary, type TapSnapshot } from "./tap-snapshot";

/** With no routed plan, the driver is due at the specialist this long before the appointment. */
export const SPECIALIST_LEAD_MINUTES = 30;
export const DEFAULT_GRACE_MINUTES = 5;
/**
 * The client step has no grace: the owner's rule is that the driver is at the
 * client at the booking time, and any full minute after it is lateness.
 */
export const CLIENT_GRACE_MINUTES = 0;

export type DriverStepStatus = "on_time" | "late" | "missing" | "upcoming";

export type DriverStep = {
  /** When the driver was due there. */
  dueAt: string;
  /** When he confirmed it; null when he has not. */
  at: string | null;
  /**
   * "missing" is a step never confirmed although its time has passed;
   * "upcoming" is one that is not due yet.
   */
  status: DriverStepStatus;
  /** Minutes past `dueAt`, set only when the step is late. */
  lateMinutes: number | null;
  /**
   * Where his phone was when he tapped, from the trip GPS: see
   * `tap-snapshot.ts`. Null when the step was not tapped; absent from a
   * report that could not load positions.
   */
  location?: (TapSnapshot & { mapPath: string | null }) | null;
};

export type DriverTripSteps = {
  specialist: DriverStep;
  client: DriverStep;
  /** Where the specialist's due time came from. */
  specialistDueBasis: "plan" | "lead";
};

export type DriverStepSummary = {
  onTime: number;
  late: number;
  missing: number;
  /** Median delay of the late ones, null when none were late. */
  medianLateMinutes: number | null;
  /** Where the taps were made, from the trip GPS. */
  location: TapLocationSummary;
};

export type DriverLateness = {
  /** Dispatched trips the two steps were judged on. */
  trips: number;
  specialist: DriverStepSummary;
  client: DriverStepSummary;
};

function judge(dueMs: number, at: string | null, graceMinutes: number, nowMs: number): DriverStep {
  const dueAt = new Date(dueMs).toISOString();
  const atMs = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(atMs)) {
    return {
      dueAt,
      at: null,
      status: nowMs > dueMs + graceMinutes * 60_000 ? "missing" : "upcoming",
      lateMinutes: null,
    };
  }
  // Whole minutes past the due time: a tap seconds after the booking minute
  // is still that minute, and the steps are only ever read to the minute.
  const minutesPast = Math.floor((atMs - dueMs) / 60_000);
  const late = minutesPast > graceMinutes;
  return {
    dueAt,
    at,
    status: late ? "late" : "on_time",
    lateMinutes: late ? minutesPast : null,
  };
}

export function driverTripSteps(input: {
  /** The appointment at the client. */
  arrivalAt: string;
  /** The routed plan's time at the specialist, when the order has a plan. */
  plannedSpecialistAt: string | null;
  driverArrivedAt: string | null;
  driverClientArrivedAt: string | null;
  /** Grace at the specialist step only; the client step has none. */
  graceMinutes: number;
  nowMs: number;
}): DriverTripSteps | null {
  const clientDueMs = Date.parse(input.arrivalAt);
  if (!Number.isFinite(clientDueMs)) return null;
  const plannedMs = input.plannedSpecialistAt ? Date.parse(input.plannedSpecialistAt) : NaN;
  const hasPlan = Number.isFinite(plannedMs);
  return {
    specialist: judge(
      hasPlan ? plannedMs : clientDueMs - SPECIALIST_LEAD_MINUTES * 60_000,
      input.driverArrivedAt,
      input.graceMinutes,
      input.nowMs,
    ),
    client: judge(clientDueMs, input.driverClientArrivedAt, CLIENT_GRACE_MINUTES, input.nowMs),
    specialistDueBasis: hasPlan ? "plan" : "lead",
  };
}

function summarizeStep(steps: DriverStep[]): DriverStepSummary {
  const delays = steps
    .flatMap((step) => (step.lateMinutes == null ? [] : [step.lateMinutes]))
    .sort((a, b) => a - b);
  const middle = delays.length >> 1;
  return {
    onTime: steps.filter((step) => step.status === "on_time").length,
    late: delays.length,
    missing: steps.filter((step) => step.status === "missing").length,
    medianLateMinutes: !delays.length
      ? null
      : delays.length % 2
        ? delays[middle]!
        : Math.round((delays[middle - 1]! + delays[middle]!) / 2),
    location: summarizeTapLocations(steps.map((step) => step.location)),
  };
}

export function summarizeDriverSteps(trips: DriverTripSteps[]): DriverLateness {
  return {
    trips: trips.length,
    specialist: summarizeStep(trips.map((trip) => trip.specialist)),
    client: summarizeStep(trips.map((trip) => trip.client)),
  };
}
