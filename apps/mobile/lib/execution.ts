import type {
  FieldOrderProgress,
  FieldSessionRole,
  FieldSessionState,
  OrderSummary,
} from "@/types/api";

/**
 * Reading an order's execution the way the office needs it.
 *
 * The field app advances a seven-link chain — confirm_ride → driver_arrived →
 * confirm_pickup → driver_client_arrived → start_service → complete_order →
 * driver_return. The office screens only
 * ever ask two things of that chain: how far has it got, and who is holding it
 * up. Both answers live here so the orders list, the order detail and the
 * status screen never disagree about a visit.
 *
 * Orders raised before the in-app workflow (and orders served by an API build
 * that predates `field_progress`) have no progress row. Those fall back to the
 * older two-timestamp `driver_session`/`specialist_session` mirror, which is
 * coarser but never wrong about whether a leg started.
 */

export type ExecutionStepId =
  | "confirm_ride"
  | "driver_arrived"
  | "confirm_pickup"
  | "driver_client_arrived"
  | "start_service"
  | "complete_order"
  | "driver_return";

export type ExecutionStep = {
  id: ExecutionStepId;
  /** Short label for the rail; the timeline adds the timestamp itself. */
  label: string;
  /** Who performs it — the person a reminder should go to. */
  owner: FieldSessionRole;
  at: string | null;
  done: boolean;
  /** The one step the chain is waiting on right now. */
  current: boolean;
};

export type ExecutionStage =
  | "not_dispatched"
  | "awaiting_driver"
  | "driver_on_the_way"
  | "driver_waiting"
  | "on_the_way_to_customer"
  | "at_customer"
  | "service_running"
  | "awaiting_driver_return"
  | "completed";

export type ExecutionState = {
  stage: ExecutionStage;
  /** One line for a badge or a card subtitle. */
  label: string;
  tone: "neutral" | "brand" | "success" | "warning" | "danger" | "info";
  steps: ExecutionStep[];
  /** Whoever must act next; null once the visit is closed or undispatched. */
  pendingRole: FieldSessionRole | null;
  pendingLabel: string | null;
  /** The driver announced he reached the specialist but she is not in yet. */
  driverWaiting: boolean;
  /** Minutes since the last recorded step, when a step is still outstanding. */
  stalledMinutes: number | null;
  /** No progress row at all — the visit has not been dispatched into the app. */
  tracked: boolean;
  completedAt: string | null;
};

const STAGE_LABEL: Record<ExecutionStage, string> = {
  not_dispatched: "لم يبدأ التنفيذ",
  awaiting_driver: "بانتظار تأكيد السائق",
  driver_on_the_way: "السائق في الطريق للأخصائية",
  driver_waiting: "السائق ينتظر الأخصائية",
  on_the_way_to_customer: "في الطريق إلى العميلة",
  at_customer: "وصل الفريق إلى العميلة",
  service_running: "الجلسة جارية",
  awaiting_driver_return: "بانتظار عودة السائق",
  completed: "اكتمل الطلب",
};

const STAGE_TONE: Record<ExecutionStage, ExecutionState["tone"]> = {
  not_dispatched: "neutral",
  awaiting_driver: "warning",
  driver_on_the_way: "info",
  driver_waiting: "warning",
  on_the_way_to_customer: "info",
  at_customer: "info",
  service_running: "brand",
  awaiting_driver_return: "warning",
  completed: "success",
};

/** Wording matches the field app's own buttons, so both sides say the same thing. */
const STEP_LABEL: Record<ExecutionStepId, string> = {
  confirm_ride: "تأكيد الرحلة",
  driver_arrived: "الوصول للأخصائية",
  confirm_pickup: "ركوب الأخصائية",
  driver_client_arrived: "الوصول للعميلة",
  start_service: "بدء الخدمة",
  complete_order: "إنهاء الخدمة",
  driver_return: "عودة السائق",
};

const STEP_ACTION_LABEL: Record<ExecutionStepId, string> = {
  confirm_ride: "تأكيد الرحلة والانطلاق",
  driver_arrived: "الوصول لمقر الأخصائية",
  confirm_pickup: "ركوب الأخصائية مع السائق",
  driver_client_arrived: "تأكيد الوصول إلى منزل العميلة",
  start_service: "بدء الخدمة عند العميلة",
  complete_order: "إنهاء الخدمة والمغادرة",
  driver_return: "إنهاء الرحلة والعودة",
};

const STEP_OWNER: Record<ExecutionStepId, FieldSessionRole> = {
  confirm_ride: "driver",
  driver_arrived: "driver",
  confirm_pickup: "specialist",
  driver_client_arrived: "driver",
  start_service: "specialist",
  complete_order: "specialist",
  driver_return: "driver",
};

const STEP_ORDER: ExecutionStepId[] = [
  "confirm_ride",
  "driver_arrived",
  "confirm_pickup",
  "driver_client_arrived",
  "start_service",
  "complete_order",
  "driver_return",
];

export const EXECUTION_STEP_LABEL = STEP_LABEL;

/**
 * The older mirror, read as a progress row.
 *
 * It only ever recorded a start and a finish per leg, so the two middle links
 * are inferred: a specialist session that started means she was picked up, and
 * a driver leg that finished means he came back.
 */
function progressFromSessions(
  driver: FieldSessionState | undefined,
  specialist: FieldSessionState | undefined,
): FieldOrderProgress | null {
  if (!driver?.started_at && !specialist?.started_at) return null;
  return {
    driverConfirmedAt: driver?.started_at ?? null,
    driverArrivedAt: specialist?.started_at ?? null,
    specialistPickupAt: specialist?.started_at ?? null,
    driverClientArrivedAt: specialist?.started_at ?? null,
    serviceStartedAt: specialist?.started_at ?? null,
    completedAt: specialist?.completed_at ?? null,
    completionOutcome: specialist?.completed_at ? "done" : null,
    completionNote: null,
    driverReturnedAt: driver?.completed_at ?? null,
    lastActivityAt:
      specialist?.completed_at ??
      specialist?.started_at ??
      driver?.completed_at ??
      driver?.started_at ??
      "",
    lastReminderAt: null,
    version: 0,
  };
}

function stampOf(
  progress: FieldOrderProgress,
  step: ExecutionStepId,
): string | null {
  switch (step) {
    case "confirm_ride":
      return progress.driverConfirmedAt;
    case "driver_arrived":
      return progress.driverArrivedAt;
    case "confirm_pickup":
      return progress.specialistPickupAt;
    case "driver_client_arrived":
      return progress.driverClientArrivedAt;
    case "start_service":
      return progress.serviceStartedAt;
    case "complete_order":
      return progress.completedAt;
    case "driver_return":
      return progress.driverReturnedAt;
  }
}

function stageOf(
  progress: FieldOrderProgress,
  current: ExecutionStepId | null,
): ExecutionStage {
  if (!current) return "completed";
  switch (current) {
    case "confirm_ride":
      return "awaiting_driver";
    case "driver_arrived":
      return "driver_on_the_way";
    case "confirm_pickup":
      return "driver_waiting";
    case "driver_client_arrived":
      return "on_the_way_to_customer";
    case "start_service":
      return "at_customer";
    case "complete_order":
      return "service_running";
    case "driver_return":
      return "awaiting_driver_return";
  }
}

/** Read one order's execution, whichever source of truth it has. */
export function executionStateOf(
  order: Pick<
    OrderSummary,
    "field_progress" | "driver_session" | "specialist_session"
  >,
  now = new Date(),
): ExecutionState {
  const progress =
    order.field_progress ??
    progressFromSessions(order.driver_session, order.specialist_session);

  if (!progress) {
    return {
      stage: "not_dispatched",
      label: STAGE_LABEL.not_dispatched,
      tone: STAGE_TONE.not_dispatched,
      steps: STEP_ORDER.map((id) => ({
        id,
        label: STEP_LABEL[id],
        owner: STEP_OWNER[id],
        at: null,
        done: false,
        current: false,
      })),
      pendingRole: null,
      pendingLabel: null,
      driverWaiting: false,
      stalledMinutes: null,
      tracked: false,
      completedAt: null,
    };
  }

  const current = STEP_ORDER.find((id) => !stampOf(progress, id)) ?? null;
  const stage = stageOf(progress, current);
  const lastActivityAt =
    progress.lastActivityAt ||
    [...STEP_ORDER]
      .reverse()
      .map((id) => stampOf(progress, id))
      .find(Boolean) ||
    null;

  return {
    stage,
    label: STAGE_LABEL[stage],
    tone: STAGE_TONE[stage],
    steps: STEP_ORDER.map((id) => ({
      id,
      label: STEP_LABEL[id],
      owner: STEP_OWNER[id],
      at: stampOf(progress, id),
      done: Boolean(stampOf(progress, id)),
      current: id === current,
    })),
    pendingRole: current ? STEP_OWNER[current] : null,
    pendingLabel: current ? STEP_ACTION_LABEL[current] : null,
    driverWaiting: stage === "driver_waiting",
    stalledMinutes:
      current && lastActivityAt
        ? Math.max(
            0,
            Math.round(
              (now.getTime() - new Date(lastActivityAt).getTime()) / 60_000,
            ),
          )
        : null,
    tracked: true,
    completedAt: progress.driverReturnedAt ?? progress.completedAt,
  };
}

/** One specialist's ride home, as the office reads it on the order. */
export type ReturnPickup = {
  specialistName: string | null;
  driverName: string | null;
  at: string | null;
  /** Minutes from the end of the service; null when she never tapped. */
  waitMinutes: number | null;
};

/**
 * Who was taken home, by whom, and how long each waited after the service.
 *
 * Beside the chain rather than in it: a visit is complete without these taps.
 * Empty until the service ends, when nobody takes her home, and from a server
 * that predates the step. The driver follows the same rule as the server's
 * `returnRideOf`.
 */
export function returnPickupsOf(
  order: Pick<
    OrderSummary,
    | "field_progress" | "trip_type" | "driver_id" | "driver_name"
    | "specialist_id" | "specialist_name" | "second_specialist_id" | "second_specialist_name"
    | "return_driver_id" | "return_driver_name"
    | "second_return_driver_id" | "second_return_driver_name"
  >,
): ReturnPickup[] {
  const progress = order.field_progress;
  if (!progress?.completedAt || progress.specialistReturnPickupAt === undefined) return [];
  const endedMs = Date.parse(progress.completedAt);
  const shared = order.return_driver_id
    ? { name: order.return_driver_name ?? null }
    : order.trip_type === "round_trip" && order.driver_id
      ? { name: order.driver_name ?? null }
      : null;
  const second = order.second_return_driver_id
    ? { name: order.second_return_driver_name ?? null }
    : shared;
  const pickup = (
    specialistName: string | null | undefined,
    ride: { name: string | null } | null,
    at: string | null | undefined,
  ): ReturnPickup[] =>
    ride
      ? [{
          specialistName: specialistName ?? null,
          driverName: ride.name,
          at: at ?? null,
          waitMinutes: at ? Math.max(0, Math.floor((Date.parse(at) - endedMs) / 60_000)) : null,
        }]
      : [];
  return [
    ...(order.specialist_id
      ? pickup(order.specialist_name, shared, progress.specialistReturnPickupAt)
      : []),
    ...(order.second_specialist_id
      ? pickup(order.second_specialist_name, second, progress.secondSpecialistReturnPickupAt)
      : []),
  ];
}

/** A ride-home row of the office timeline, beside the chain. */
export type ReturnTimelineStep = {
  id: string;
  label: string;
  owner: FieldSessionRole;
  /** Who makes the tap, by name. */
  ownerName: string | null;
  at: string | null;
};

/**
 * The ride home as timeline rows, placed after «إنهاء الخدمة»: the return
 * driver's «رجعت للأخصائية» and her «ركبت مع السائق للرجوع», per specialist.
 *
 * Never the current step and never holding up the visit. Empty before the
 * service starts, when nobody takes her home, and from an older server.
 */
export function returnTimelineStepsOf(
  order: Pick<
    OrderSummary,
    | "field_progress" | "trip_type" | "driver_id" | "driver_name"
    | "specialist_id" | "specialist_name" | "second_specialist_id" | "second_specialist_name"
    | "return_driver_id" | "return_driver_name"
    | "second_return_driver_id" | "second_return_driver_name"
  >,
): ReturnTimelineStep[] {
  const progress = order.field_progress;
  if (!progress?.serviceStartedAt) return [];
  const shared = order.return_driver_id
    ? { id: order.return_driver_id, name: order.return_driver_name ?? null }
    : order.trip_type === "round_trip" && order.driver_id
      ? { id: order.driver_id, name: order.driver_name ?? null }
      : null;
  const second = order.second_return_driver_id
    ? { id: order.second_return_driver_id, name: order.second_return_driver_name ?? null }
    : shared;
  const both = Boolean(order.specialist_id && order.second_specialist_id);
  const slots = [
    order.specialist_id && shared
      ? {
          key: "first",
          specialist: order.specialist_name ?? null,
          driver: shared,
          arrivedAt: progress.driverReturnArrivedAt,
          pickedUpAt: progress.specialistReturnPickupAt,
        }
      : null,
    order.second_specialist_id && second
      ? {
          key: "second",
          specialist: order.second_specialist_name ?? null,
          driver: second,
          arrivedAt: progress.secondDriverReturnArrivedAt,
          pickedUpAt: progress.secondSpecialistReturnPickupAt,
        }
      : null,
  ].filter((slot): slot is NonNullable<typeof slot> => Boolean(slot));
  // One driver taking both home taps once; show his arrival once.
  const sameDriver = slots.length === 2 && slots[0]!.driver.id === slots[1]!.driver.id;
  return slots.flatMap((slot, index) => {
    const suffix = both && slot.specialist ? ` (${slot.specialist})` : "";
    const rows: ReturnTimelineStep[] = [];
    if (slot.arrivedAt !== undefined && !(sameDriver && index === 1)) {
      rows.push({
        id: `return_arrival_${slot.key}`,
        label: `رجعت للأخصائية${sameDriver ? "" : suffix}`,
        owner: "driver",
        ownerName: slot.driver.name,
        at: slot.arrivedAt ?? (sameDriver ? slots[1]!.arrivedAt ?? null : null),
      });
    }
    if (slot.pickedUpAt !== undefined) {
      rows.push({
        id: `return_pickup_${slot.key}`,
        label: `ركبت مع السائق للرجوع${suffix}`,
        owner: "specialist",
        ownerName: slot.specialist,
        at: slot.pickedUpAt ?? null,
      });
    }
    return rows;
  });
}

/**
 * Is this order late enough to say so out loud?
 *
 * Deliberately generous: the salon's own reminder cron waits 30 minutes before
 * nudging anyone, so anything under that is just a step in progress, not a
 * problem worth colouring a card red.
 */
export function executionIsStalled(state: ExecutionState): boolean {
  return state.tracked && (state.stalledMinutes ?? 0) >= 30;
}

/** "٤٥ د" / "٣ س" — how long the current step has been outstanding. */
export function stalledLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} دقيقة`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} س و${rest} د` : `${hours} ساعة`;
}

export const ROLE_LABEL: Record<FieldSessionRole, string> = {
  driver: "السائق",
  specialist: "الأخصائية",
};
