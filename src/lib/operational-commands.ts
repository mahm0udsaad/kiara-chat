import "server-only";

import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import type { AgentRole } from "@/lib/tenant";
import type { FieldOrderAction, FieldStaffRole } from "@/lib/field-staff";
import type { TripType } from "@/lib/types";

export type OperationalConflictCode =
  | "ORDER_VERSION_CONFLICT"
  | "ORDER_ALREADY_DISPATCHED"
  | "ORDER_DISPATCH_IN_PROGRESS"
  | "COMMAND_IN_PROGRESS"
  | "FIELD_VERSION_CONFLICT"
  | "FIELD_ACTION_OUT_OF_SEQUENCE"
  | "FIELD_CANCEL_NOT_ALLOWED";

const CONFLICT_CODES = new Set<OperationalConflictCode>([
  "ORDER_VERSION_CONFLICT",
  "ORDER_ALREADY_DISPATCHED",
  "ORDER_DISPATCH_IN_PROGRESS",
  "COMMAND_IN_PROGRESS",
  "FIELD_VERSION_CONFLICT",
  "FIELD_ACTION_OUT_OF_SEQUENCE",
  "FIELD_CANCEL_NOT_ALLOWED",
]);

export class OperationalCommandError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail: Record<string, unknown> | null = null,
  ) {
    super(code);
    this.name = "OperationalCommandError";
  }

  get isConflict(): boolean {
    return CONFLICT_CODES.has(this.code as OperationalConflictCode);
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new OperationalCommandError("COMMAND_RESPONSE_INVALID");
  }
  return value as Record<string, unknown>;
}

function commandError(error: {
  message?: string;
  details?: string | null;
}): OperationalCommandError {
  const code = error.message?.trim() || "COMMAND_FAILED";
  let detail: Record<string, unknown> | null = null;
  if (error.details) {
    try {
      detail = recordOf(JSON.parse(error.details));
    } catch {
      detail = null;
    }
  }
  return new OperationalCommandError(code, detail);
}

async function rpc(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { data, error } = await getAdminSupabaseClient().rpc(name, args);
  if (error) throw commandError(error);
  return recordOf(data);
}

export interface OperationsActor {
  userId: string;
  teamMemberId: string | null;
  role: AgentRole;
}

export async function updateOrderCommand(input: {
  restaurantId: string;
  orderId: string;
  expectedVersion: number;
  idempotencyKey: string;
  actor: OperationsActor;
  patch: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  return rpc("kiara_command_update_driver_order", {
    p_restaurant_id: input.restaurantId,
    p_order_id: input.orderId,
    p_expected_version: input.expectedVersion,
    p_idempotency_key: input.idempotencyKey,
    p_actor_user_id: input.actor.userId,
    p_actor_team_member_id: input.actor.teamMemberId,
    p_actor_role: input.actor.role,
    p_patch: input.patch,
  });
}

export async function prepareOrderDispatchCommand(input: {
  restaurantId: string;
  orderId: string;
  expectedVersion: number;
  idempotencyKey: string;
  actor: OperationsActor;
  specialistId: string;
  secondSpecialistId: string | null;
  driverId: string;
  tripType: TripType;
  price: number | null;
  /** Settled at dispatch: the command refuses a blank or placeholder address. */
  customerLocation: string;
  /** Stored on the order for the app, and queued as the WhatsApp copy. */
  driverNote: string;
  specialistNote: string;
  /** `whatsapp-media` storage path of the specialist's voice note, if any. */
  specialistVoicePath: string | null;
  /** Absent numbers are not an error — that recipient gets the app copy only. */
  driverPhone: string | null;
  specialistPhone: string | null;
  secondSpecialistPhone: string | null;
  /** Null keeps the photo already on the order rather than clearing it. */
  doorPhotoPath: string | null;
  /** Optional; prices the trip. Null leaves the order's district as it is. */
  districtId?: string | null;
}): Promise<Record<string, unknown>> {
  // v3 only when a district was chosen, so a dispatch without one keeps
  // working on a database that has not received the districts migration.
  const args = {
    p_restaurant_id: input.restaurantId,
    p_order_id: input.orderId,
    p_expected_version: input.expectedVersion,
    p_idempotency_key: input.idempotencyKey,
    p_actor_user_id: input.actor.userId,
    p_actor_team_member_id: input.actor.teamMemberId,
    p_actor_role: input.actor.role,
    p_specialist_id: input.specialistId,
    p_second_specialist_id: input.secondSpecialistId,
    p_driver_id: input.driverId,
    p_trip_type: input.tripType,
    p_price: input.price,
    p_customer_location: input.customerLocation,
    p_driver_note: input.driverNote,
    p_specialist_note: input.specialistNote,
    p_specialist_voice_path: input.specialistVoicePath,
    p_driver_phone: input.driverPhone,
    p_specialist_phone: input.specialistPhone,
    p_second_specialist_phone: input.secondSpecialistPhone,
    p_door_photo_path: input.doorPhotoPath,
  };
  return input.districtId
    ? rpc("kiara_command_prepare_order_dispatch_v3", {
        ...args,
        p_district_id: input.districtId,
      })
    : rpc("kiara_command_prepare_order_dispatch_v2", args);
}

export interface ClaimedOutboxEvent {
  claimed: boolean;
  status?: string;
  event: {
    id: string;
    payload: {
      recipient: string;
      recipientRole: "driver" | "specialist";
      body: string;
    };
  };
}

/**
 * Take exclusive ownership of one queued WhatsApp copy.
 *
 * The claim is what keeps a message from going out twice when a dispatch is
 * retried: a second attempt finds the event already `processing` or `sent` and
 * declines it rather than re-sending.
 */
export async function claimOutboxEvent(input: {
  restaurantId: string;
  commandId: string;
  eventId: string;
}): Promise<ClaimedOutboxEvent> {
  return (await rpc("kiara_claim_outbox_event", {
    p_restaurant_id: input.restaurantId,
    p_command_id: input.commandId,
    p_event_id: input.eventId,
  })) as unknown as ClaimedOutboxEvent;
}

export async function finishOrderDispatchCommand(input: {
  restaurantId: string;
  orderId: string;
  commandId: string;
  /** WhatsApp results only — the order is `sent` because it was assigned. */
  driverSent: boolean;
  specialistSent: boolean;
  secondSpecialistSent: boolean;
  driverError: string | null;
  specialistError: string | null;
  secondSpecialistError: string | null;
}): Promise<Record<string, unknown>> {
  return rpc("kiara_command_finish_order_dispatch_v2", {
    p_restaurant_id: input.restaurantId,
    p_order_id: input.orderId,
    p_command_id: input.commandId,
    p_driver_sent: input.driverSent,
    p_specialist_sent: input.specialistSent,
    p_second_specialist_sent: input.secondSpecialistSent,
    p_driver_error: input.driverError,
    p_specialist_error: input.specialistError,
    p_second_specialist_error: input.secondSpecialistError,
  });
}

export interface FieldLocationEvidence {
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  capturedAt?: string;
  source: "device" | "manual_exception";
  permissionState?: string;
  exceptionReason?: string;
}

export async function fieldOrderStepCommand(input: {
  restaurantId: string;
  orderId: string;
  expectedVersion: number;
  idempotencyKey: string;
  actorUserId: string;
  fieldStaffAccountId: string;
  role: FieldStaffRole;
  rosterId: string;
  action: FieldOrderAction;
  location: FieldLocationEvidence | null;
  completionOutcome?: "done" | "not_done" | null;
  completionNote?: string | null;
}): Promise<Record<string, unknown>> {
  return rpc("kiara_command_field_order_step_v2", {
    p_restaurant_id: input.restaurantId,
    p_order_id: input.orderId,
    p_expected_version: input.expectedVersion,
    p_idempotency_key: input.idempotencyKey,
    p_actor_user_id: input.actorUserId,
    p_field_staff_account_id: input.fieldStaffAccountId,
    p_role: input.role,
    p_roster_id: input.rosterId,
    p_action: input.action,
    p_location: input.location,
    p_completion_outcome: input.completionOutcome ?? null,
    p_completion_note: input.completionNote ?? null,
  });
}

/** No expected version: see `20261219150000_specialist_return_pickup.sql`. */
export async function confirmReturnPickupCommand(input: {
  restaurantId: string;
  orderId: string;
  idempotencyKey: string;
  actorUserId: string;
  fieldStaffAccountId: string;
  specialistId: string;
}): Promise<Record<string, unknown>> {
  return rpc("kiara_command_confirm_return_pickup", {
    p_restaurant_id: input.restaurantId,
    p_order_id: input.orderId,
    p_idempotency_key: input.idempotencyKey,
    p_actor_user_id: input.actorUserId,
    p_field_staff_account_id: input.fieldStaffAccountId,
    p_specialist_id: input.specialistId,
  });
}

/** No expected version: see `20261221120000_driver_return_arrival.sql`. */
export async function confirmReturnArrivalCommand(input: {
  restaurantId: string;
  orderId: string;
  idempotencyKey: string;
  actorUserId: string;
  fieldStaffAccountId: string;
  driverId: string;
}): Promise<Record<string, unknown>> {
  return rpc("kiara_command_driver_return_arrived", {
    p_restaurant_id: input.restaurantId,
    p_order_id: input.orderId,
    p_idempotency_key: input.idempotencyKey,
    p_actor_user_id: input.actorUserId,
    p_field_staff_account_id: input.fieldStaffAccountId,
    p_driver_id: input.driverId,
  });
}

export async function cancelAcceptedFieldOrderCommand(input: {
  restaurantId: string;
  orderId: string;
  expectedVersion: number;
  idempotencyKey: string;
  actorUserId: string;
  fieldStaffAccountId: string;
  driverId: string;
  reason: string;
}): Promise<Record<string, unknown>> {
  return rpc("kiara_command_cancel_accepted_driver_order", {
    p_restaurant_id: input.restaurantId,
    p_order_id: input.orderId,
    p_expected_version: input.expectedVersion,
    p_idempotency_key: input.idempotencyKey,
    p_actor_user_id: input.actorUserId,
    p_field_staff_account_id: input.fieldStaffAccountId,
    p_driver_id: input.driverId,
    p_reason: input.reason,
  });
}
