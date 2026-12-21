import "server-only";

import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { WHATSAPP_MEDIA_BUCKET } from "@/lib/storage-media";
import { normalizePhone } from "@/lib/phone";
import {
  cancelAcceptedFieldOrderCommand,
  confirmReturnArrivalCommand,
  confirmReturnPickupCommand,
  fieldOrderStepCommand,
  type FieldLocationEvidence,
} from "@/lib/operational-commands";
import type { DriverOrderStatus, FieldOrderProgressState, TripType } from "@/lib/types";
import { returnArrivalOpen, returnPickupOpen, returnRideOf } from "@/lib/return-pickup";
import { getOrderPunctuality, isTripTrackingActive, type PunctualitySummary } from "@/lib/punctuality";

export type FieldStaffRole = "specialist" | "driver";
export type FieldOrderAction =
  | "confirm_ride"
  | "driver_arrived"
  | "confirm_pickup"
  | "driver_client_arrived"
  | "start_service"
  | "complete_order"
  | "driver_return"
  /** Hers, after the chain: see {@link FieldOrder.returnPickup}. */
  | "confirm_return_pickup"
  /** His, beside the chain: see {@link FieldOrder.returnArrival}. */
  | "confirm_return_arrival";

export type FieldOrderListView = "today" | "upcoming" | "previous" | "done";

export interface FieldOrderListOptions {
  view?: FieldOrderListView;
  dayStart?: string;
  dayEnd?: string;
}

export interface FieldStaffSession {
  kind: "field";
  userId: string;
  accountId: string;
  role: FieldStaffRole;
  rosterId: string;
  displayName: string;
  phone: string | null;
  nationality: string | null;
  preferredLanguage: string | null;
}

/** One definition, shared with the operations app's order payload. */
export type FieldOrderProgress = FieldOrderProgressState;

export interface FieldOrder {
  id: string;
  viewerRole: FieldStaffRole;
  status: DriverOrderStatus;
  specialistId: string | null;
  secondSpecialistId: string | null;
  driverId: string | null;
  returnDriverId: string | null;
  secondReturnDriverId: string | null;
  arrivalAt: string;
  durationMinutes: number;
  tripType: TripType;
  customerName: string | null;
  customerPhone: string;
  customerLocation: string;
  specialistName: string | null;
  secondSpecialistName: string | null;
  driverName: string | null;
  returnDriverName: string | null;
  secondReturnDriverName: string | null;
  /** Approved visit services in the order the specialist should perform them. */
  services: Array<{
    id: string;
    name: string;
    minutes: number;
  }>;
  progress: FieldOrderProgress;
  nextAction: FieldOrderAction | null;
  nextActionLabel: string | null;
  canAct: boolean;
  /**
   * The specialist's last tap, «لقد ركبت مع السواق», when somebody takes her
   * home. Null for drivers, for a one-way visit with no return driver, and once
   * the time to record it has passed. Kept apart from `nextAction` because an
   * installed app that does not know an action crashes when it is tapped; it
   * ignores this field instead.
   */
  returnPickup: {
    at: string | null;
    canAct: boolean;
    driverName: string | null;
  } | null;
  /**
   * The return driver's «رجعت للأخصائية», once he is back at the customer's
   * door to take her home. Open from the start of the service. Null for
   * specialists and for drivers who take nobody home on this order. Beside the
   * chain for the same reason as `returnPickup`.
   */
  returnArrival: {
    at: string | null;
    canAct: boolean;
    /** Whom he takes home, for the button's confirmation. */
    specialistNames: string[];
  } | null;
  /** Available only to the assigned driver after acceptance and before pickup. */
  canCancel: boolean;
  /**
   * The dispatch note written for THIS reader — the driver's copy for a driver,
   * the specialist's (already translated to her language) for a specialist.
   * Null on orders dispatched before the app-only migration, which carried
   * their instructions over WhatsApp instead.
   */
  note: string | null;
  /** Signed, short-lived URL for the specialist's recorded note, if any. */
  voiceNoteUrl: string | null;
  /**
   * The customer's door, for the driver only — a pin puts him on the street,
   * this shows him which gate. Null for the specialist, who is driven there.
   */
  doorPhotoUrl: string | null;
  /** Timing plan and evidence summary. Exact continuous GPS points stay server-only. */
  punctuality: PunctualitySummary | null;
  /**
   * Whether the driver's phone should be sending trip GPS for this order now.
   * Detail screen only; null on lists, for specialists, or when unknown.
   * Independent of `punctuality`, which needs both pins to exist.
   */
  tripTrackingActive: boolean | null;
}

export interface FieldStaffAccountSummary {
  id: string;
  role: FieldStaffRole;
  rosterId: string;
  phone: string | null;
  isActive: boolean;
}

const E164 = /^\+[1-9]\d{7,14}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RIYADH_DAY = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Riyadh",
});

async function rekazServicesForFieldOrder(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  row: Record<string, unknown>,
): Promise<FieldOrder["services"]> {
  const phone = normalizePhone(String(row.customer_phone ?? ""));
  const arrivalAt = String(row.arrival_at ?? "");
  if (!phone || !Number.isFinite(Date.parse(arrivalAt))) return [];
  const day = RIYADH_DAY.format(new Date(arrivalAt));
  const { data, error } = await admin
    .from("rekaz_reservations")
    .select("source_id, arrival_at, payload, status")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .ilike("customer_phone", `%${phone}%`)
    .is("removed_at", null)
    .gte("arrival_at", `${day}T00:00:00+03:00`)
    .lte("arrival_at", `${day}T23:59:59+03:00`)
    .order("arrival_at");
  if (error) throw new Error(error.message);
  return (data ?? [])
    .filter((service) => service.status !== "Cancelled")
    .map((service) => {
      const payload = service.payload as
        | { service?: string; durationMinutes?: number }
        | null;
      return {
        id: String(service.source_id),
        name: payload?.service?.trim() || "خدمة",
        minutes: Math.max(Number(payload?.durationMinutes) || 0, 0),
      };
    });
}

export function normalizeLoginPhone(value: string): string {
  const trimmed = value.trim();
  const leadingPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  return leadingPlus ? `+${digits}` : digits;
}

function accountRosterId(row: Record<string, unknown>, role: FieldStaffRole): string {
  return String(role === "specialist" ? row.specialist_id : row.driver_id);
}

export async function listFieldStaffAccounts(): Promise<FieldStaffAccountSummary[]> {
  const admin = getAdminSupabaseClient();
  const { data, error } = await admin
    .from("field_staff_accounts")
    .select("id, role, specialist_id, driver_id, is_active, auth_user_id")
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) {
    if (error.message.includes("field_staff_accounts")) return [];
    throw new Error(error.message);
  }

  return Promise.all(
    (data ?? []).map(async (row) => {
      const role = row.role as FieldStaffRole;
      const auth = await admin.auth.admin.getUserById(row.auth_user_id as string);
      return {
        id: row.id as string,
        role,
        rosterId: accountRosterId(row as Record<string, unknown>, role),
        phone: auth.data.user?.phone ?? null,
        isActive: Boolean(row.is_active),
      };
    })
  );
}

export async function provisionFieldStaffAccount(input: {
  role: FieldStaffRole;
  rosterId: string;
  password: string;
}): Promise<FieldStaffAccountSummary> {
  if (!UUID.test(input.rosterId)) throw new Error("الحساب غير صحيح");
  if (input.password.length < 8) {
    throw new Error("كلمة المرور يجب أن تكون 8 أحرف على الأقل");
  }

  const admin = getAdminSupabaseClient();
  const rosterTable = input.role === "specialist" ? "specialists" : "drivers";
  const rosterColumn = input.role === "specialist" ? "specialist_id" : "driver_id";
  const { data: roster, error: rosterError } = await admin
    .from(rosterTable)
    .select("id, full_name, phone, is_active")
    .eq("id", input.rosterId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (rosterError) throw new Error(rosterError.message);
  if (!roster) throw new Error("الموظف غير موجود");
  if (!roster.is_active) throw new Error("فعّلي الموظف أولاً");

  const phone = normalizeLoginPhone(String(roster.phone ?? ""));
  if (!E164.test(phone)) {
    throw new Error("أضيفي رقم الموظف بصيغة دولية مثل +9665… قبل إنشاء الدخول");
  }

  const { data: existing } = await admin
    .from("field_staff_accounts")
    .select("id, auth_user_id, is_active")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq(rosterColumn, input.rosterId)
    .maybeSingle();

  if (existing) {
    const { error: updateAuthError } = await admin.auth.admin.updateUserById(
      existing.auth_user_id as string,
      {
        phone,
        password: input.password,
        phone_confirm: true,
        app_metadata: {
          kiara_role: input.role,
          kiara_restaurant_id: KIARA_RESTAURANT_ID,
        },
      }
    );
    if (updateAuthError) throw new Error(updateAuthError.message);
    await admin
      .from("field_staff_accounts")
      .update({ is_active: true })
      .eq("id", existing.id);
    return {
      id: existing.id as string,
      role: input.role,
      rosterId: input.rosterId,
      phone,
      isActive: true,
    };
  }

  const { data: created, error: authError } = await admin.auth.admin.createUser({
    phone,
    password: input.password,
    phone_confirm: true,
    app_metadata: {
      kiara_role: input.role,
      kiara_restaurant_id: KIARA_RESTAURANT_ID,
    },
    user_metadata: { full_name: roster.full_name },
  });
  if (authError || !created.user) {
    throw new Error(authError?.message ?? "تعذّر إنشاء حساب الدخول");
  }

  const { data: account, error: accountError } = await admin
    .from("field_staff_accounts")
    .insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      auth_user_id: created.user.id,
      role: input.role,
      specialist_id: input.role === "specialist" ? input.rosterId : null,
      driver_id: input.role === "driver" ? input.rosterId : null,
      is_active: true,
    })
    .select("id")
    .single();
  if (accountError) {
    await admin.auth.admin.deleteUser(created.user.id).catch(() => undefined);
    throw new Error(accountError.message);
  }

  return {
    id: account.id as string,
    role: input.role,
    rosterId: input.rosterId,
    phone,
    isActive: true,
  };
}

export async function getFieldStaffSession(): Promise<FieldStaffSession | null> {
  const supabase = await createServerSupabaseClient();
  const { data: claims, error } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub;
  if (error || typeof userId !== "string" || !userId) return null;

  const admin = getAdminSupabaseClient();
  const { data: account } = await admin
    .from("field_staff_accounts")
    .select("id, role, specialist_id, driver_id")
    .eq("auth_user_id", userId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("is_active", true)
    .maybeSingle();
  if (!account) return null;

  const role = account.role as FieldStaffRole;
  const rosterId = accountRosterId(account as Record<string, unknown>, role);
  const table = role === "specialist" ? "specialists" : "drivers";
  const { data: rosterData } = await admin
    .from(table)
    .select(
      role === "specialist"
        ? "full_name, phone, is_active, nationality, preferred_language"
        : "full_name, phone, is_active",
    )
    .eq("id", rosterId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  const roster = rosterData as unknown as {
    full_name: string;
    phone: string | null;
    is_active: boolean;
    nationality?: string | null;
    preferred_language?: string | null;
  } | null;
  if (!roster?.is_active) return null;

  return {
    kind: "field",
    userId,
    accountId: account.id as string,
    role,
    rosterId,
    displayName: roster.full_name as string,
    phone: (roster.phone as string | null) ?? null,
    nationality:
      role === "specialist" ? ((roster.nationality as string | null) ?? null) : null,
    preferredLanguage:
      role === "specialist"
        ? ((roster.preferred_language as string | null) ?? null)
        : null,
  };
}

function progressOf(row: Record<string, unknown> | null | undefined): FieldOrderProgress {
  const now = new Date().toISOString();
  return {
    driverConfirmedAt: (row?.driver_confirmed_at as string | null) ?? null,
    driverArrivedAt: (row?.driver_arrived_at as string | null) ?? null,
    specialistPickupAt: (row?.specialist_pickup_at as string | null) ?? null,
    driverClientArrivedAt:
      (row?.driver_client_arrived_at as string | null) ?? null,
    serviceStartedAt: (row?.service_started_at as string | null) ?? null,
    completedAt: (row?.completed_at as string | null) ?? null,
    completionOutcome:
      row?.completion_outcome === "done" || row?.completion_outcome === "not_done"
        ? row.completion_outcome
        : row?.completed_at
          ? "done"
          : null,
    completionNote: (row?.completion_note as string | null) ?? null,
    driverReturnedAt: (row?.driver_returned_at as string | null) ?? null,
    specialistReturnPickupAt:
      (row?.specialist_return_pickup_at as string | null) ?? null,
    secondSpecialistReturnPickupAt:
      (row?.second_specialist_return_pickup_at as string | null) ?? null,
    driverReturnArrivedAt:
      (row?.driver_return_arrived_at as string | null) ?? null,
    secondDriverReturnArrivedAt:
      (row?.second_driver_return_arrived_at as string | null) ?? null,
    lastActivityAt: (row?.last_activity_at as string | null) ?? now,
    lastReminderAt: (row?.last_reminder_at as string | null) ?? null,
    version: Number(row?.version ?? 1),
  };
}

export function nextFieldAction(
  progress: FieldOrderProgress
): { action: FieldOrderAction | null; role: FieldStaffRole | null; label: string | null } {
  if (!progress.driverConfirmedAt) {
    return { action: "confirm_ride", role: "driver", label: "تأكيد الرحلة والانطلاق" };
  }
  if (!progress.driverArrivedAt) {
    return { action: "driver_arrived", role: "driver", label: "وصلتُ لمقر الأخصائية" };
  }
  if (!progress.specialistPickupAt) {
    return { action: "confirm_pickup", role: "specialist", label: "ركبتُ مع السائق" };
  }
  if (!progress.driverClientArrivedAt) {
    return {
      action: "driver_client_arrived",
      role: "driver",
      label: "تأكيد الوصول إلى منزل العميلة",
    };
  }
  if (!progress.serviceStartedAt) {
    return { action: "start_service", role: "specialist", label: "بدء الخدمة عند العميلة" };
  }
  if (!progress.completedAt) {
    return { action: "complete_order", role: "specialist", label: "إنهاء الخدمة والمغادرة" };
  }
  if (!progress.driverReturnedAt) {
    return { action: "driver_return", role: "driver", label: "إنهاء الرحلة والعودة" };
  }
  return { action: null, role: null, label: null };
}

const ORDER_COLS_BASE =
  "id, conversation_id, specialist_id, driver_id, arrival_at, customer_location, customer_phone, duration_minutes, trip_type, status";
const ORDER_COLS_WITH_SECOND = `${ORDER_COLS_BASE}, second_specialist_id`;
const ORDER_COLS_WITH_NOTES = `${ORDER_COLS_WITH_SECOND}, driver_note, specialist_note, specialist_voice_path, door_photo_path`;
const ORDER_COLS_WITH_RETURN = `${ORDER_COLS_WITH_NOTES}, return_driver_id`;
const ORDER_COLS_WITH_SECOND_RETURN = `${ORDER_COLS_WITH_RETURN}, second_return_driver_id`;

function nextFieldActionForViewer(
  progress: FieldOrderProgress,
  row: Record<string, unknown>,
  session: FieldStaffSession,
): { action: FieldOrderAction | null; label: string | null; canAct: boolean } {
  const next = nextFieldAction(progress);
  if (session.role === "specialist") {
    if (progress.completedAt) return { action: null, label: null, canAct: false };
    return {
      action: next.action,
      label: next.label,
      canAct: next.role === "specialist",
    };
  }

  const primaryDriverId = (row.driver_id as string | null) ?? null;
  const assignedReturnDriverId =
    (row.return_driver_id as string | null) ?? null;
  const secondReturnDriverId =
    (row.second_return_driver_id as string | null) ?? null;
  const returnDriverId =
    assignedReturnDriverId ??
    (row.trip_type === "round_trip" ? primaryDriverId : null);
  const isOutboundDriver = session.rosterId === primaryDriverId;
  const isReturnDriver =
    session.rosterId === returnDriverId ||
    session.rosterId === secondReturnDriverId;

  if (isOutboundDriver && !progress.driverClientArrivedAt) {
    return {
      action: next.action,
      label: next.label,
      canAct: next.role === "driver",
    };
  }
  if (isReturnDriver && !progress.driverReturnedAt) {
    return {
      action: "driver_return",
      label: "إنهاء الرحلة والعودة",
      canAct: Boolean(progress.completedAt),
    };
  }
  return { action: null, label: null, canAct: false };
}

/**
 * Her return ride, as her own screen needs it. Reads the stamp for the place
 * she holds on the order, so two specialists never see each other's tap.
 */
function returnPickupForViewer(
  progress: FieldOrderProgress,
  progressRow: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
  session: FieldStaffSession,
  driverNames: Map<string, string>,
): FieldOrder["returnPickup"] {
  // The column is absent until the migration runs; offering the step before
  // then would only show her an error.
  if (
    session.role !== "specialist" ||
    !progressRow ||
    !("specialist_return_pickup_at" in progressRow)
  ) {
    return null;
  }
  const isFirst = row.specialist_id === session.rosterId;
  const ride = returnRideOf(
    {
      trip_type: row.trip_type as TripType,
      driver_id: (row.driver_id as string | null) ?? null,
      return_driver_id: (row.return_driver_id as string | null) ?? null,
      second_return_driver_id: (row.second_return_driver_id as string | null) ?? null,
    },
    isFirst ? "first" : "second",
  );
  if (!ride) return null;
  const at = isFirst
    ? progress.specialistReturnPickupAt
    : progress.secondSpecialistReturnPickupAt;
  const canAct = returnPickupOpen(progress.completedAt, at, Date.now());
  // Never tapped and too late to: leave the finished visit as it always looked.
  if (progress.completedAt && !at && !canAct) return null;
  return { at, canAct, driverName: driverNames.get(ride.driverId) ?? null };
}

/**
 * His return-arrival tap, as his own screen needs it. One tap covers every
 * specialist he takes home; it counts as made once any of hers is stamped.
 */
function returnArrivalForViewer(
  progress: FieldOrderProgress,
  progressRow: Record<string, unknown> | undefined,
  row: Record<string, unknown>,
  session: FieldStaffSession,
  specialistNames: Map<string, string>,
): FieldOrder["returnArrival"] {
  if (
    session.role !== "driver" ||
    !progressRow ||
    !("driver_return_arrived_at" in progressRow)
  ) {
    return null;
  }
  const order = {
    trip_type: row.trip_type as TripType,
    driver_id: (row.driver_id as string | null) ?? null,
    return_driver_id: (row.return_driver_id as string | null) ?? null,
    second_return_driver_id: (row.second_return_driver_id as string | null) ?? null,
  };
  const slots = [
    { id: row.specialist_id as string | null, slot: "first" as const, at: progress.driverReturnArrivedAt },
    { id: row.second_specialist_id as string | null, slot: "second" as const, at: progress.secondDriverReturnArrivedAt },
  ].filter(
    (slot): slot is typeof slot & { id: string } =>
      Boolean(slot.id) && returnRideOf(order, slot.slot)?.driverId === session.rosterId,
  );
  if (!slots.length) return null;
  const at = slots.map((slot) => slot.at).filter((value): value is string => Boolean(value)).sort()[0] ?? null;
  const canAct = slots.some((slot) =>
    returnArrivalOpen(progress.serviceStartedAt, progress.completedAt, slot.at, Date.now()),
  );
  if (!at && !canAct && progress.completedAt) return null;
  return {
    at,
    // Once he has closed the trip, a forgotten arrival tap is not offered back.
    canAct: !at && canAct && !progress.driverReturnedAt,
    specialistNames: slots
      .map((slot) => specialistNames.get(slot.id))
      .filter((name): name is string => Boolean(name)),
  };
}

/** Long enough to open the order, play the note and study the photo. */
const ATTACHMENT_URL_TTL_SECONDS = 3600;

async function loadOrdersForSession(
  session: FieldStaffSession,
  options: FieldOrderListOptions & { orderId?: string } = {},
) {
  const admin = getAdminSupabaseClient();
  const build = (cols: string) => {
    let query = admin
      .from("driver_orders")
      .select(cols)
      .eq("restaurant_id", KIARA_RESTAURANT_ID);
    query = session.role === "specialist"
      ? query.or(
          `specialist_id.eq.${session.rosterId},second_specialist_id.eq.${session.rosterId}`,
        )
      : cols.includes("second_return_driver_id")
        ? query.or(
            `driver_id.eq.${session.rosterId},return_driver_id.eq.${session.rosterId},second_return_driver_id.eq.${session.rosterId}`,
          )
        : cols.includes("return_driver_id")
        ? query.or(
            `driver_id.eq.${session.rosterId},return_driver_id.eq.${session.rosterId}`,
          )
        : query.eq("driver_id", session.rosterId);
    if (options.orderId) {
      query = query.eq("id", options.orderId);
    } else if (options.view && options.dayStart && options.dayEnd) {
      if (options.view === "today") {
        query = query.gte("arrival_at", options.dayStart).lt("arrival_at", options.dayEnd);
      } else if (options.view === "upcoming") {
        query = query.gte("arrival_at", options.dayEnd);
      } else if (options.view === "previous") {
        query = query.lt("arrival_at", options.dayStart);
      }
    } else if (!options.view) {
      // Backward-compatible window for older mobile builds that do not send a
      // list view yet.
      query = query
        .gte("arrival_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
        .lte("arrival_at", new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString());
    }
    const descending = options.view === "previous" || options.view === "done";
    return query
      .order("arrival_at", { ascending: !descending })
      .limit(options.view === "done" ? 250 : 100);
  };

  // Same deploy-ahead-of-migration guard the operations reads use: without the
  // notes the app is merely quieter, so a missing column must not blank out
  // the field team's day.
  let { data: orders, error } = await build(ORDER_COLS_WITH_SECOND_RETURN);
  if (error?.message.includes("second_return_driver_id")) {
    ({ data: orders, error } = await build(ORDER_COLS_WITH_RETURN));
  }
  if (error?.message.includes("return_driver_id")) {
    ({ data: orders, error } = await build(ORDER_COLS_WITH_NOTES));
  }
  if (
    error?.message.includes("_note") ||
    error?.message.includes("_voice_path") ||
    error?.message.includes("door_photo_path")
  ) {
    ({ data: orders, error } = await build(ORDER_COLS_BASE));
  }
  if (error) throw new Error(error.message);
  const rows = (orders ?? []) as unknown as Record<string, unknown>[];
  const conversationIds = [...new Set(rows.map((row) => row.conversation_id as string))];
  const specialistIds = [...new Set(rows.flatMap((row) => [
    row.specialist_id as string,
    row.second_specialist_id as string,
  ]).filter(Boolean))];
  const driverIds = [...new Set(rows.flatMap((row) => [
    row.driver_id as string,
    row.return_driver_id as string,
    row.second_return_driver_id as string,
  ]).filter(Boolean))];
  const orderIds = rows.map((row) => row.id as string);

  const [conversationResult, specialistResult, driverResult, progressResult, servicesResult] = await Promise.all([
    conversationIds.length
      ? admin.from("conversations").select("id, customer_name").in("id", conversationIds)
      : Promise.resolve({ data: [] }),
    specialistIds.length
      ? admin.from("specialists").select("id, full_name").in("id", specialistIds)
      : Promise.resolve({ data: [] }),
    driverIds.length
      ? admin.from("drivers").select("id, full_name").in("id", driverIds)
      : Promise.resolve({ data: [] }),
    orderIds.length
      ? admin.from("field_order_progress").select("*").in("order_id", orderIds)
      : Promise.resolve({ data: [] }),
    options.orderId && orderIds.length
      ? admin
          .from("order_visit_services")
          .select("id, order_id, name, minutes, starts_at, assigned_specialist_id")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .in("order_id", orderIds)
          .order("starts_at")
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (
    servicesResult.error &&
    servicesResult.error.code !== "PGRST205" &&
    !/order_visit_services|schema cache/i.test(servicesResult.error.message)
  ) {
    throw new Error(servicesResult.error.message);
  }

  const conversations = new Map(
    (conversationResult.data ?? []).map((row) => [row.id as string, row.customer_name as string | null])
  );
  const specialists = new Map(
    (specialistResult.data ?? []).map((row) => [row.id as string, row.full_name as string])
  );
  const drivers = new Map(
    (driverResult.data ?? []).map((row) => [row.id as string, row.full_name as string])
  );
  const progressRows = new Map(
    (progressResult.data ?? []).map((row) => [row.order_id as string, row as Record<string, unknown>])
  );
  const servicesByOrder = new Map<string, FieldOrder["services"]>();
  for (const row of servicesResult.data ?? []) {
    const orderId = row.order_id as string;
    // When two specialists share a visit, each reads her own list. A service
    // with no assignee belongs to whoever is on the order, so it stays on
    // both lists — which is every service on every visit dispatched before
    // the work could be divided.
    const assignedTo = (row.assigned_specialist_id as string | null) ?? null;
    if (
      assignedTo &&
      session.role === "specialist" &&
      assignedTo !== session.rosterId
    ) {
      continue;
    }
    const services = servicesByOrder.get(orderId) ?? [];
    services.push({
      id: row.id as string,
      name: row.name as string,
      minutes: Number(row.minutes),
    });
    servicesByOrder.set(orderId, services);
  }
  if (options.orderId && rows[0] && !servicesByOrder.has(options.orderId)) {
    servicesByOrder.set(
      options.orderId,
      await rekazServicesForFieldOrder(admin, rows[0]),
    );
  }

  // Signed here rather than exposed as a path: the field app has no media route
  // of its own, and a raw bucket path is useless to it anyway.
  const signUrls = async (column: string): Promise<Map<string, string>> => {
    const urls = new Map<string, string>();
    const present = rows.filter((row) => row[column]);
    if (!present.length) return urls;
    const signed = await admin.storage
      .from(WHATSAPP_MEDIA_BUCKET)
      .createSignedUrls(
        present.map((row) => row[column] as string),
        ATTACHMENT_URL_TTL_SECONDS,
      );
    (signed.data ?? []).forEach((entry, index) => {
      if (entry.signedUrl) urls.set(present[index].id as string, entry.signedUrl);
    });
    return urls;
  };
  // Each attachment is signed only for the role it was made for: her recorded
  // instructions are hers, and the door photo is the driver's problem to solve.
  const [voiceUrls, doorUrls] = await Promise.all([
    session.role === "specialist" ? signUrls("specialist_voice_path") : new Map(),
    session.role === "driver" ? signUrls("door_photo_path") : new Map(),
  ]);

  const punctualityByOrder = new Map<string, PunctualitySummary | null>();
  if (options.orderId && rows[0]) {
    // Detail-only: planning can call OSRM and should not turn a 100-row list
    // into 100 route calculations. Capped so a slow route or short-link lookup
    // never holds up the order screen; the card appears on the next refresh.
    try {
      punctualityByOrder.set(
        String(rows[0].id),
        await Promise.race([
          getOrderPunctuality(String(rows[0].id)),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_500)),
        ]),
      );
    } catch (error) {
      console.warn("[punctuality] detail unavailable", error);
      punctualityByOrder.set(String(rows[0].id), null);
    }
  }
  // Only the assigned outbound driver ever sends trip GPS. Unknown (null) on
  // any failure: the phone then leaves a running trip alone rather than
  // stopping or starting anything on a guess.
  let tripTrackingActive: boolean | null = null;
  if (options.orderId && rows[0] && session.role === "driver" && rows[0].driver_id === session.rosterId) {
    tripTrackingActive = await Promise.race([
      isTripTrackingActive(String(rows[0].id)),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_500)),
    ]).catch((error) => {
      console.warn("[trip-tracking] state unavailable", error);
      return null;
    });
  }

  const mapped = rows.map((row): FieldOrder => {
    const progress = progressOf(progressRows.get(row.id as string));
    const next = nextFieldActionForViewer(progress, row, session);
    const status = row.status as DriverOrderStatus;
    const cancelled = status === "cancelled";
    return {
      id: row.id as string,
      viewerRole: session.role,
      status,
      specialistId: (row.specialist_id as string | null) ?? null,
      secondSpecialistId: (row.second_specialist_id as string | null) ?? null,
      driverId: (row.driver_id as string | null) ?? null,
      returnDriverId: (row.return_driver_id as string | null) ?? null,
      secondReturnDriverId:
        (row.second_return_driver_id as string | null) ?? null,
      arrivalAt: row.arrival_at as string,
      durationMinutes: Number(row.duration_minutes),
      tripType: row.trip_type as TripType,
      customerName: conversations.get(row.conversation_id as string) ?? null,
      customerPhone: row.customer_phone as string,
      customerLocation: row.customer_location as string,
      specialistName: row.specialist_id
        ? specialists.get(row.specialist_id as string) ?? null
        : null,
      secondSpecialistName: row.second_specialist_id
        ? specialists.get(row.second_specialist_id as string) ?? null
        : null,
      driverName: row.driver_id ? drivers.get(row.driver_id as string) ?? null : null,
      returnDriverName: row.return_driver_id
        ? drivers.get(row.return_driver_id as string) ?? null
        : null,
      secondReturnDriverName: row.second_return_driver_id
        ? drivers.get(row.second_return_driver_id as string) ?? null
        : null,
      services: servicesByOrder.get(row.id as string) ?? [],
      progress,
      nextAction: cancelled ? null : next.action,
      nextActionLabel: cancelled ? null : next.label,
      canAct: !cancelled && next.canAct,
      returnPickup: cancelled
        ? null
        : returnPickupForViewer(
            progress,
            progressRows.get(row.id as string),
            row,
            session,
            drivers,
          ),
      returnArrival: cancelled
        ? null
        : returnArrivalForViewer(
            progress,
            progressRows.get(row.id as string),
            row,
            session,
            specialists,
          ),
      canCancel:
        !cancelled &&
        session.role === "driver" &&
        row.driver_id === session.rosterId &&
        Boolean(progress.driverConfirmedAt) &&
        !progress.specialistPickupAt,
      note:
        ((session.role === "specialist"
          ? row.specialist_note
          : row.driver_note) as string | null) ?? null,
      voiceNoteUrl:
        session.role === "specialist"
          ? voiceUrls.get(row.id as string) ?? null
          : null,
      doorPhotoUrl:
        session.role === "driver" ? doorUrls.get(row.id as string) ?? null : null,
      punctuality: punctualityByOrder.get(row.id as string) ?? null,
      tripTrackingActive: options.orderId && row.id === rows[0]?.id ? tripTrackingActive : null,
    };
  });
  return options.view === "done"
    ? mapped.filter((order) => {
        if (session.role === "specialist") return Boolean(order.progress.completedAt);
        const isReturnDriver =
          order.returnDriverId === session.rosterId ||
          order.secondReturnDriverId === session.rosterId ||
          (order.tripType === "round_trip" && order.driverId === session.rosterId);
        return isReturnDriver
          ? Boolean(order.progress.driverReturnedAt)
          : Boolean(order.progress.driverClientArrivedAt);
      })
    : mapped;
}

export async function listFieldOrders(
  session: FieldStaffSession,
  options: FieldOrderListOptions = {},
): Promise<FieldOrder[]> {
  await touchFieldStaffActivity(session.accountId);
  return loadOrdersForSession(session, options);
}

export async function getFieldOrder(
  session: FieldStaffSession,
  orderId: string
): Promise<FieldOrder | null> {
  if (!UUID.test(orderId)) return null;
  await touchFieldStaffActivity(session.accountId);
  return (await loadOrdersForSession(session, { orderId }))[0] ?? null;
}

export async function updateFieldOrder(
  session: FieldStaffSession,
  orderId: string,
  action: FieldOrderAction,
  command: {
    expectedVersion: number;
    idempotencyKey: string;
    location: FieldLocationEvidence | null;
    completionOutcome?: "done" | "not_done" | null;
    completionNote?: string | null;
  },
): Promise<FieldOrder> {
  const currentOrder = await getFieldOrder(session, orderId);
  if (!currentOrder) throw new Error("الطلب غير موجود أو غير مخصص لك");
  if (action === "confirm_return_pickup") {
    return confirmReturnPickup(session, currentOrder, command.idempotencyKey);
  }
  if (action === "confirm_return_arrival") {
    return confirmReturnArrival(session, currentOrder, command.idempotencyKey);
  }
  const expectedAction = currentOrder.nextAction;
  if (
    action === "start_service" &&
    !currentOrder.progress.driverClientArrivedAt
  ) {
    throw new Error("يجب أن يؤكد السائق وصوله إلى منزل العميلة أولًا");
  }
  if (expectedAction !== action) {
    throw new Error("هذه الخطوة غير متاحة الآن");
  }
  if (!currentOrder.canAct) {
    throw new Error("هذه الخطوة تخص عضو الفريق الآخر");
  }

  const completionNote = command.completionNote?.trim() || null;
  if (action === "complete_order") {
    if (
      command.completionOutcome !== "done" &&
      command.completionOutcome !== "not_done"
    ) {
      throw new Error("اختاري هل تم تنفيذ الخدمة أم لا");
    }
    if (completionNote && completionNote.length > 500) {
      throw new Error("الملاحظة يجب ألا تزيد عن 500 حرف");
    }
  } else if (command.completionOutcome || completionNote) {
    throw new Error("ملاحظة النتيجة متاحة عند إنهاء الخدمة فقط");
  }

  const result = await fieldOrderStepCommand({
    restaurantId: KIARA_RESTAURANT_ID,
    orderId,
    expectedVersion: command.expectedVersion,
    idempotencyKey: command.idempotencyKey,
    actorUserId: session.userId,
    fieldStaffAccountId: session.accountId,
    role: session.role,
    rosterId: session.rosterId,
    action,
    location: command.location,
    completionOutcome: command.completionOutcome ?? null,
    completionNote,
  });
  const progress = result.progress as Record<string, unknown> | undefined;
  const actionTime =
    action === "confirm_ride"
      ? progress?.driver_confirmed_at
      : action === "driver_arrived"
        ? progress?.driver_arrived_at
        : action === "confirm_pickup"
          ? progress?.specialist_pickup_at
          : action === "driver_client_arrived"
            ? progress?.driver_client_arrived_at
            : action === "start_service"
              ? progress?.service_started_at
              : action === "complete_order"
                ? progress?.completed_at
                : progress?.driver_returned_at;
  const now = typeof actionTime === "string" ? actionTime : new Date().toISOString();

  await mirrorFieldProgressToConversation(orderId, action, now);

  await touchFieldStaffActivity(session.accountId, now);
  const updated = await getFieldOrder(session, orderId);
  if (!updated) throw new Error("تعذّر تحميل الطلب بعد التحديث");
  return updated;
}

/**
 * Her tap in the return car. Outside the step chain on purpose: it checks no
 * version, so a driver closing his trip at the same moment cannot refuse it,
 * and it changes nothing on the conversation — the visit was already complete.
 */
async function confirmReturnPickup(
  session: FieldStaffSession,
  order: FieldOrder,
  idempotencyKey: string,
): Promise<FieldOrder> {
  // The first tap landed but its answer never reached the phone.
  if (order.returnPickup?.at) return order;
  if (!order.returnPickup?.canAct) throw new Error("هذه الخطوة غير متاحة الآن");
  await confirmReturnPickupCommand({
    restaurantId: KIARA_RESTAURANT_ID,
    orderId: order.id,
    idempotencyKey,
    actorUserId: session.userId,
    fieldStaffAccountId: session.accountId,
    specialistId: session.rosterId,
  });
  const updated = await getFieldOrder(session, order.id);
  if (!updated) throw new Error("تعذّر تحميل الطلب بعد التحديث");
  return updated;
}

/** His «رجعت للأخصائية»: like her return tap, no version and no mirror. */
async function confirmReturnArrival(
  session: FieldStaffSession,
  order: FieldOrder,
  idempotencyKey: string,
): Promise<FieldOrder> {
  if (order.returnArrival?.at) return order;
  if (!order.returnArrival?.canAct) throw new Error("هذه الخطوة غير متاحة الآن");
  await confirmReturnArrivalCommand({
    restaurantId: KIARA_RESTAURANT_ID,
    orderId: order.id,
    idempotencyKey,
    actorUserId: session.userId,
    fieldStaffAccountId: session.accountId,
    driverId: session.rosterId,
  });
  const updated = await getFieldOrder(session, order.id);
  if (!updated) throw new Error("تعذّر تحميل الطلب بعد التحديث");
  return updated;
}

export async function cancelAcceptedFieldOrder(
  session: FieldStaffSession,
  orderId: string,
  command: {
    expectedVersion: number;
    idempotencyKey: string;
    reason: string;
  },
): Promise<{ order: FieldOrder; replayed: boolean }> {
  if (session.role !== "driver") {
    throw new Error("إلغاء الطلب متاح للسائق فقط");
  }
  const reason = command.reason.trim();
  if (reason.length < 3 || reason.length > 500) {
    throw new Error("اكتب سبب الإلغاء من 3 إلى 500 حرف");
  }
  const result = await cancelAcceptedFieldOrderCommand({
    restaurantId: KIARA_RESTAURANT_ID,
    orderId,
    expectedVersion: command.expectedVersion,
    idempotencyKey: command.idempotencyKey,
    actorUserId: session.userId,
    fieldStaffAccountId: session.accountId,
    driverId: session.rosterId,
    reason,
  });
  await touchFieldStaffActivity(session.accountId);
  const updated = await getFieldOrder(session, orderId);
  if (!updated) throw new Error("تعذّر تحميل الطلب بعد الإلغاء");
  return { order: updated, replayed: result.replayed === true };
}

async function mirrorFieldProgressToConversation(
  orderId: string,
  action: Exclude<FieldOrderAction, "confirm_return_pickup" | "confirm_return_arrival">,
  at: string
): Promise<void> {
  const admin = getAdminSupabaseClient();
  const { data: order } = await admin
    .from("driver_orders")
    .select("conversation_id")
    .eq("id", orderId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (!order) return;
  const { data: conversation } = await admin
    .from("conversations")
    .select("metadata, status")
    .eq("id", order.conversation_id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (!conversation) return;
  const metadata = (conversation.metadata as Record<string, unknown> | null) ?? {};
  const root =
    metadata.field_sessions &&
    typeof metadata.field_sessions === "object" &&
    !Array.isArray(metadata.field_sessions)
      ? (metadata.field_sessions as Record<string, unknown>)
      : {};
  const orderRoot =
    root[orderId] && typeof root[orderId] === "object" && !Array.isArray(root[orderId])
      ? (root[orderId] as Record<string, unknown>)
      : {};
  const driver =
    orderRoot.driver && typeof orderRoot.driver === "object" && !Array.isArray(orderRoot.driver)
      ? (orderRoot.driver as Record<string, unknown>)
      : {};
  const specialist =
    orderRoot.specialist &&
    typeof orderRoot.specialist === "object" &&
    !Array.isArray(orderRoot.specialist)
      ? (orderRoot.specialist as Record<string, unknown>)
      : {};

  const nextDriver = { ...driver };
  const nextSpecialist = { ...specialist };
  if (action === "confirm_ride") nextDriver.started_at = driver.started_at ?? at;
  if (action === "driver_arrived") nextDriver.arrived_at = driver.arrived_at ?? at;
  if (action === "start_service") {
    nextSpecialist.started_at = specialist.started_at ?? at;
  }
  if (action === "complete_order") {
    nextSpecialist.completed_at = specialist.completed_at ?? at;
  }
  // The driver's leg closes when he confirms the return trip, not when the
  // specialist starts the service — that only means he dropped her and left.
  if (action === "driver_return") nextDriver.completed_at = driver.completed_at ?? at;
  const completing = action === "complete_order";
  const nextMetadata = {
    ...metadata,
    ...(action === "start_service" || completing
      ? {
          booking_stage: completing ? "completed" : "in_progress",
          cs_status: completing ? "resolved" : "open",
        }
      : {}),
    field_sessions: {
      ...root,
      [orderId]: {
        ...orderRoot,
        driver: nextDriver,
        specialist: nextSpecialist,
      },
    },
  };
  await admin
    .from("conversations")
    .update({
      metadata: nextMetadata,
      ...(completing ? { status: "resolved" } : {}),
    })
    .eq("id", order.conversation_id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
}

/**
 * The field app polls its order list and the open order every 20–30 s, and
 * each poll used to rewrite this stamp — 77k row updates (and as many dead
 * tuples and WAL records) for a value nothing reads at that resolution. The
 * stamp now moves at most once per window: a poll inside it matches no row.
 */
export const FIELD_ACTIVITY_WRITE_WINDOW_MS = 5 * 60_000;

export async function touchFieldStaffActivity(
  accountId: string,
  at = new Date().toISOString()
): Promise<void> {
  const staleBefore = new Date(
    Date.parse(at) - FIELD_ACTIVITY_WRITE_WINDOW_MS
  ).toISOString();
  await getAdminSupabaseClient()
    .from("field_staff_accounts")
    .update({ last_app_activity_at: at })
    .eq("id", accountId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .or(
      `last_app_activity_at.is.null,last_app_activity_at.lt."${staleBefore}"`
    );
}

export async function ensureFieldOrderProgress(orderId: string): Promise<void> {
  const now = new Date().toISOString();
  await getAdminSupabaseClient().from("field_order_progress").upsert(
    {
      order_id: orderId,
      restaurant_id: KIARA_RESTAURANT_ID,
      last_activity_at: now,
    },
    { onConflict: "order_id", ignoreDuplicates: true }
  );
}
