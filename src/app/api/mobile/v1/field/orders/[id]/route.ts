import {
  getFieldOrder,
  updateFieldOrder,
  type FieldOrderAction,
} from "@/lib/field-staff";
import { notifyFieldDriverArrived, notifyNextFieldStep } from "@/lib/field-push";
import { notifyOrderStepWatchers } from "@/lib/inbox-notifications";
import {
  authorizeFieldStaffRequest,
  mobileData,
  mobileError,
  mobileServerError,
} from "@/lib/mobile/http";
import { OperationalCommandError } from "@/lib/operational-commands";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ACTIONS = new Set<FieldOrderAction>([
  "confirm_ride",
  "driver_arrived",
  "confirm_pickup",
  "driver_client_arrived",
  "start_service",
  "complete_order",
  "driver_return",
  "confirm_return_pickup",
  "confirm_return_arrival",
]);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorizeFieldStaffRequest(request);
  if (auth.response) return auth.response;
  const { id } = await params;
  try {
    const order = await getFieldOrder(auth.session, id);
    if (!order) return mobileError(404, "FIELD_ORDER_NOT_FOUND", "Order not found");
    return mobileData({ order });
  } catch (error) {
    return mobileServerError(error, "FIELD_ORDER_FAILED", "Unable to load the order");
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorizeFieldStaffRequest(request);
  if (auth.response) return auth.response;
  const body = await request.json().catch(() => ({}));
  const action = body?.action as FieldOrderAction;
  if (!ACTIONS.has(action)) {
    return mobileError(400, "INVALID_FIELD_ACTION", "Unsupported order action");
  }
  const expectedVersion = Number(body?.expectedVersion);
  const idempotencyKey = String(body?.idempotencyKey ?? "").trim();
  // An app old enough to predate the done/not-done sheet sends no outcome at
  // all: its button said "أؤكد انتهاء الخدمة ومغادرتي منزل العميلة", which is
  // "done" in every sense but the field name. Refusing those left three
  // specialists unable to finish a visit for ten days — their binaries cannot
  // take an update, so the server is the only place this can be met.
  const completionOutcome =
    body?.completionOutcome === "done" || body?.completionOutcome === "not_done"
      ? body.completionOutcome
      : action === "complete_order"
        ? "done"
        : null;
  const completionNote = String(body?.completionNote ?? "").trim() || null;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return mobileError(
      400,
      "EXPECTED_VERSION_REQUIRED",
      "expectedVersion must be a positive integer",
    );
  }
  if (!UUID.test(idempotencyKey)) {
    return mobileError(
      400,
      "IDEMPOTENCY_KEY_REQUIRED",
      "idempotencyKey must be a UUID",
    );
  }

  if (completionNote && completionNote.length > 500) {
    return mobileError(
      400,
      "FIELD_COMPLETION_NOTE_INVALID",
      "Completion note must be 500 characters or fewer",
    );
  }
  const { id } = await params;
  try {
    const order = await updateFieldOrder(auth.session, id, action, {
      expectedVersion,
      idempotencyKey,
      location:
        body?.location && typeof body.location === "object"
          ? body.location
          : null,
      completionOutcome,
      completionNote,
    });
    // The office coordinator follows every step, not only the two the field
    // team is pushed about. Fired before the field fan-out and awaited on its
    // own inside, so neither delivery can delay or fail the other.
    void notifyOrderStepWatchers({
      orderId: order.id,
      action,
      customerName: order.customerName,
      // Her return tap is about her and the driver taking her home, who need
      // not be the order's first specialist or its outbound driver.
      ...(action === "confirm_return_pickup"
        ? {
            driverName: order.returnPickup?.driverName ?? null,
            specialistName: auth.session.displayName,
          }
        : action === "confirm_return_arrival"
          ? {
              driverName: auth.session.displayName,
              specialistName: order.returnArrival?.specialistNames.join(" و") || null,
            }
          : { driverName: order.driverName, specialistName: order.specialistName }),
      completionOutcome,
      completionNote,
    });
    // Nobody in the field has a next step because she got in the car, and the
    // driver was already told to close his trip when the service ended.
    if (action === "confirm_return_pickup" || action === "confirm_return_arrival") {
      return mobileData({ order });
    }
    try {
      if (action === "driver_arrived") {
        // The required arrival step hands the order to the specialist. Use the
        // more useful "your ride is here" notification for that hand-off.
        const delivery = await notifyFieldDriverArrived({
          orderId: order.id,
          specialistId: order.specialistId,
          secondSpecialistId: order.secondSpecialistId,
          customerName: order.customerName,
        });
        if (delivery.failed) {
          console.error("[field-push] Driver-arrival notification failed", delivery);
        }
      } else {
        const delivery = await notifyNextFieldStep({
          orderId: order.id,
          specialistId: order.specialistId,
          secondSpecialistId: order.secondSpecialistId,
          driverId: order.driverId,
          returnDriverId: order.returnDriverId,
          secondReturnDriverId: order.secondReturnDriverId,
          tripType: order.tripType,
          progress: order.progress,
        });
        if (delivery.failed) {
          console.error("[field-push] Next-step notification failed", delivery);
        }
      }
    } catch (pushError) {
      // The operational step is already committed. Never turn a transient push
      // outage into a retry of the action itself.
      console.error("[field-push] Unable to send field notification", pushError);
    }
    return mobileData({ order });
  } catch (error) {
    if (error instanceof OperationalCommandError && error.isConflict) {
      return mobileError(
        409,
        error.code,
        "The order changed or this step was already completed. Refresh before continuing.",
      );
    }
    if (error instanceof Error && error.message.includes("غير متاحة")) {
      return mobileError(409, "FIELD_ACTION_OUT_OF_SEQUENCE", error.message);
    }
    return mobileServerError(error, "FIELD_ACTION_FAILED", "Unable to save the order step");
  }
}
