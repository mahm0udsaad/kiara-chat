/**
 * Driver dispatch: the specialists + drivers rosters and the order that lands
 * in the field team's app and on their WhatsApp. The assignment, its note and
 * its voice note live on the order and are read back by the app; the same note
 * is copied to WhatsApp, because a driver on the road does not open an app the
 * moment a job lands. The app copy is the one that cannot fail. All
 * reads/writes go through the RLS-respecting
 * authed client and are pinned to Kiara's tenant (RLS enforces it too). Roster
 * writes are additionally gated to admins by the API routes.
 */
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { formatDuration, LOCATION_UNSET, TRIP_TYPE_LABEL } from "@/lib/format";
import { fieldSessionStateOf } from "@/lib/field-session";
import { ensureFieldOrderProgress } from "@/lib/field-staff";
import {
  notifyFieldOrderAssigned,
  notifyFieldOrderCancelled,
  notifyFieldOrderUpdated,
} from "@/lib/field-push";
import { findSharedLocationInConversation } from "@/lib/location";
import {
  SPECIALIST_LANGUAGES,
  specialistDispatchLanguageOf,
} from "@/lib/specialist-languages";
import {
  fallbackSpecialistOrderMessage,
  specialistFallbackCodeOf,
  specialistFallbackLabel,
} from "@/lib/specialist-dispatch-fallback";
import {
  hasArabic,
  latinName,
  localServiceName,
} from "@/lib/service-name-glossary";
import {
  arrivalNotice,
  planServiceOwners,
  reconcileVisit,
  type MissingService,
  type RekazServiceState,
} from "@/lib/visit-service-plan";
import { normalizePhone } from "@/lib/phone";
import { claimRelease } from "@/lib/rekaz-claim";
import { rekazDispatchRefusal, type ReservationOrderIntent } from "@/lib/rekaz-visit-gate";
import {
  claimOutboxEvent,
  finishOrderDispatchCommand,
  prepareOrderDispatchCommand,
  updateOrderCommand,
  type OperationsActor,
} from "@/lib/operational-commands";
import {
  findOrCreateConversation,
  rememberConversationTransport,
} from "@/lib/server-conversations";
import { defaultOutboundProvider } from "@/lib/transport";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { districtNames } from "@/lib/districts";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { translateMessage } from "@/lib/translate";
import {
  specialistOrderCancelledCopy,
  specialistOrderUpdatedCopy,
  type SpecialistFieldCopy,
} from "@/lib/field-notification-copy";
import { uploadBase64Media } from "@/lib/storage-media";
import { isOpenWaConfigured, ordersNumber } from "@/lib/orders-number";
import type {
  Specialist,
  Driver,
  DriverOrder,
  DriverOrderRow,
  DispatchSettings,
  FieldOrderProgressState,
  TripType,
} from "@/lib/types";

type AuthedClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;

const SPECIALIST_COLS = "id, full_name, phone, is_active, nationality, preferred_language";
const SPECIALIST_COLS_WITH_PICKUP = `${SPECIALIST_COLS}, pickup_latitude, pickup_longitude, pickup_location_label`;
const NATIONALITY_SPECIALIST_COLS = "id, full_name, phone, is_active, nationality";
/** Until the nationality migration runs, reads fall back to these columns. */
const LEGACY_SPECIALIST_COLS = "id, full_name, phone, is_active";
const missingPreferredLanguage = (err: { message: string } | null) =>
  Boolean(err?.message.includes("preferred_language"));
const missingNationality = (err: { message: string } | null) =>
  Boolean(err?.message.includes("nationality"));
const missingPickupCoordinates = (err: { message: string } | null) =>
  Boolean(err?.message.includes("pickup_latitude") || err?.message.includes("pickup_longitude") || err?.message.includes("pickup_location_label"));
const NATIONALITY_SCHEMA_ERROR =
  "تحديث الجنسيات غير مطبّق على قاعدة البيانات. تواصلي مع مسؤول النظام ثم أعيدي المحاولة.";
const LANGUAGE_SCHEMA_ERROR =
  "تحديث لغات الأخصائيات غير مطبّق على قاعدة البيانات. تواصلي مع مسؤول النظام ثم أعيدي المحاولة.";
const DRIVER_COLS = "id, full_name, phone, is_active";
/**
 * The columns that existed before the operational command migration. Kept as
 * the floor of the fallback ladder so a deploy that lands ahead of its
 * migration degrades instead of blanking the orders screen — which is exactly
 * what happened: every mobile calendar request died on `driver_orders.version
 * does not exist`, and the employee saw only "تعذر تحميل البيانات".
 */
const ORDER_COLS_LEGACY =
  "id, conversation_id, specialist_id, driver_id, arrival_at, customer_location, customer_phone, duration_minutes, trip_type, price, status, sent_at, created_at, updated_at";
const ORDER_COLS = `${ORDER_COLS_LEGACY}, version, dispatch_state, active_dispatch_command_id, dispatch_started_at`;
/** Adds the editor. Falls back to ORDER_COLS until that migration runs. */
const ORDER_COLS_WITH_EDITOR = `${ORDER_COLS}, updated_by`;
/** Adds the Rekaz link. Falls back again until 20260811194500 runs. */
const ORDER_COLS_WITH_REKAZ = `${ORDER_COLS_WITH_EDITOR}, rekaz_source_id`;
/** Adds the app-only dispatch notes. Falls back until 20260902100000 runs. */
const ORDER_COLS_WITH_NOTES = `${ORDER_COLS_WITH_REKAZ}, driver_note, specialist_note, specialist_voice_path`;
/** Adds the door photo. Falls back until 20260903090000 runs. */
const ORDER_COLS_WITH_DOOR = `${ORDER_COLS_WITH_NOTES}, door_photo_path`;
/** Adds the optional second specialist. Falls back until its migration runs. */
const ORDER_COLS_WITH_SECOND_SPECIALIST = `${ORDER_COLS_WITH_DOOR}, second_specialist_id`;
/** Adds the optional return-only driver and their independent fare. */
const ORDER_COLS_WITH_RETURN_DRIVER = `${ORDER_COLS_WITH_SECOND_SPECIALIST}, return_driver_id, return_price`;
/** Adds an independent return override for the second specialist. */
const ORDER_COLS_WITH_SECOND_RETURN_DRIVER = `${ORDER_COLS_WITH_RETURN_DRIVER}, second_return_driver_id, second_return_price`;
/** Adds the district that prices the trip. Falls back until 20261006140000 runs. */
const ORDER_COLS_WITH_DISTRICT = `${ORDER_COLS_WITH_SECOND_RETURN_DRIVER}, district_id`;
const ORDER_COLS_WITH_DISTRICT_BEFORE_SECOND_RETURN = `${ORDER_COLS_WITH_RETURN_DRIVER}, district_id`;
const operationalOrderScore = (row: Partial<DriverOrder>) =>
  (row.status === "sent" ? 8 : 0) +
  (row.driver_id ? 4 : 0) +
  (row.specialist_id ? 2 : 0) +
  (row.rekaz_source_id ? 1 : 0);
const missingUpdatedBy = (err: { message: string } | null) =>
  Boolean(err?.message.includes("updated_by"));
const missingRekazLink = (err: { message: string } | null) =>
  Boolean(err?.message.includes("rekaz_source_id"));
const missingDoorPhoto = (err: { message: string } | null) =>
  Boolean(err?.message.includes("door_photo_path"));
const missingSecondSpecialist = (err: { message: string } | null) =>
  Boolean(err?.message.includes("second_specialist_id"));
const missingReturnDriver = (err: { message: string } | null) =>
  Boolean(
    err?.message.includes("return_driver_id") ||
      err?.message.includes("return_price"),
  );
const missingSecondReturnDriver = (err: { message: string } | null) =>
  Boolean(
    err?.message.includes("second_return_driver_id") ||
      err?.message.includes("second_return_price"),
  );
const missingDistrict = (err: { message: string } | null) =>
  Boolean(err?.message.includes("district_id"));
const missingDispatchNotes = (err: { message: string } | null) =>
  Boolean(
    err?.message.includes("driver_note") ||
      err?.message.includes("specialist_note") ||
      err?.message.includes("specialist_voice_path"),
  );
const missingOperationalColumns = (err: { message: string } | null) =>
  Boolean(
    err?.message.includes("version") ||
      err?.message.includes("dispatch_state") ||
      err?.message.includes("active_dispatch_command_id") ||
      err?.message.includes("dispatch_started_at"),
  );

/**
 * Fill in what the un-migrated database cannot answer.
 *
 * `version` is deliberately 0 rather than 1: every command compares against a
 * real stored version, so a synthesized value must never look like one an
 * employee could successfully submit. Reads render; writes still fail loudly
 * until the migration lands.
 */
function withLegacyOperationalDefaults(rows: DriverOrder[]): DriverOrder[] {
  return rows.map((row) => ({
    ...row,
    version: 0,
    dispatch_state:
      row.status === "sent" ? "sent" : row.status === "failed" ? "failed" : "idle",
    active_dispatch_command_id: null,
    dispatch_started_at: null,
  }));
}

// -------------------------------------------------------------- pricing

/**
 * Read the tenant's dispatch prices. Owner/manager-only — the authed client is
 * used so RLS (dispatch_settings_select → is_restaurant_admin) rejects agents.
 * Returns zeros when nothing has been configured yet.
 */
export async function getDispatchSettings(): Promise<DispatchSettings> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("dispatch_settings")
    .select("full_trip_price, half_trip_price")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return {
    fullTripPrice: Number(data?.full_trip_price ?? 0),
    halfTripPrice: Number(data?.half_trip_price ?? 0),
  };
}

/** Upsert the tenant's dispatch prices. Admin-only (enforced by RLS + route). */
export async function saveDispatchSettings(
  userId: string,
  prices: DispatchSettings
): Promise<DispatchSettings> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("dispatch_settings")
    .upsert(
      {
        restaurant_id: KIARA_RESTAURANT_ID,
        full_trip_price: prices.fullTripPrice,
        half_trip_price: prices.halfTripPrice,
        updated_by: userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "restaurant_id" }
    )
    .select("full_trip_price, half_trip_price")
    .single();
  if (error) throw new Error(error.message);
  return {
    fullTripPrice: Number(data.full_trip_price),
    halfTripPrice: Number(data.half_trip_price),
  };
}

// ------------------------------------------------------------ specialists

export async function listSpecialists(
  opts: { activeOnly?: boolean } = {}
): Promise<Specialist[]> {
  const supabase = await createServerSupabaseClient();
  const run = async (cols: string) => {
    let q = supabase
      .from("specialists")
      .select(cols)
      .eq("restaurant_id", KIARA_RESTAURANT_ID);
    if (opts.activeOnly) q = q.eq("is_active", true);
    return q.order("full_name");
  };
  let { data, error } = await run(SPECIALIST_COLS_WITH_PICKUP);
  if (missingPickupCoordinates(error)) ({ data, error } = await run(SPECIALIST_COLS));
  if (missingPreferredLanguage(error)) ({ data, error } = await run(NATIONALITY_SPECIALIST_COLS));
  if (missingNationality(error)) ({ data, error } = await run(LEGACY_SPECIALIST_COLS));
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Specialist[];
}

export async function createSpecialist(
  userId: string,
  fullName: string,
  phone: string | null,
  nationality: string | null = null,
  preferredLanguage: string | null = null,
): Promise<Specialist> {
  const supabase = await createServerSupabaseClient();
  const insert = (mode: "full" | "nationality" | "legacy") =>
    supabase
      .from("specialists")
      .insert({
        restaurant_id: KIARA_RESTAURANT_ID,
        full_name: fullName.trim(),
        phone: phone?.trim() || null,
        ...(mode !== "legacy" ? { nationality } : {}),
        ...(mode === "full" ? { preferred_language: preferredLanguage } : {}),
        created_by: userId,
      })
      .select(
        mode === "full"
          ? SPECIALIST_COLS
          : mode === "nationality"
            ? NATIONALITY_SPECIALIST_COLS
            : LEGACY_SPECIALIST_COLS,
      )
      .single();
  let { data, error } = await insert("full");
  if (missingPreferredLanguage(error)) {
    if (preferredLanguage) throw new Error(LANGUAGE_SCHEMA_ERROR);
    ({ data, error } = await insert("nationality"));
  }
  if (missingNationality(error)) {
    // Creating without a nationality can remain compatible with an older
    // schema. If one was chosen, retrying without it would discard the value
    // while falsely reporting a successful save.
    if (nationality) throw new Error(NATIONALITY_SCHEMA_ERROR);
    ({ data, error } = await insert("legacy"));
  }
  if (error) throw new Error(error.message);
  return data as unknown as Specialist;
}

/** Fields an admin may change on a roster row; omitted keys are left untouched. */
export interface RosterPatch {
  fullName?: string;
  phone?: string | null;
  isActive?: boolean;
  /** Specialists only — the drivers table has no such column. */
  nationality?: string | null;
  /** Specialists only — explicit app/dispatch language override. */
  preferredLanguage?: string | null;
  pickupLatitude?: number | null;
  pickupLongitude?: number | null;
  pickupLocationLabel?: string | null;
}

function buildRosterPatch(patch: RosterPatch): Record<string, unknown> {
  const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.fullName !== undefined) upd.full_name = patch.fullName.trim();
  if (patch.phone !== undefined) upd.phone = patch.phone?.trim() || null;
  if (patch.isActive !== undefined) upd.is_active = patch.isActive;
  if (patch.nationality !== undefined) upd.nationality = patch.nationality;
  if (patch.preferredLanguage !== undefined) upd.preferred_language = patch.preferredLanguage;
  if (patch.pickupLatitude !== undefined) upd.pickup_latitude = patch.pickupLatitude;
  if (patch.pickupLongitude !== undefined) upd.pickup_longitude = patch.pickupLongitude;
  if (patch.pickupLocationLabel !== undefined) upd.pickup_location_label = patch.pickupLocationLabel?.trim() || null;
  return upd;
}

export async function updateSpecialist(
  id: string,
  patch: RosterPatch
): Promise<Specialist> {
  const supabase = await createServerSupabaseClient();
  const run = (cols: string, body: Record<string, unknown>) =>
    supabase
      .from("specialists")
      .update(body)
      .eq("id", id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .select(cols)
      .single();
  let { data, error } = await run(SPECIALIST_COLS_WITH_PICKUP, buildRosterPatch(patch));
  if (missingPickupCoordinates(error)) {
    if (patch.pickupLatitude !== undefined || patch.pickupLongitude !== undefined || patch.pickupLocationLabel !== undefined) {
      throw new Error("تحديث مواقع الأخصائيات غير مطبّق على قاعدة البيانات.");
    }
    ({ data, error } = await run(SPECIALIST_COLS, buildRosterPatch(patch)));
  }
  if (missingPreferredLanguage(error)) {
    if (patch.preferredLanguage !== undefined) throw new Error(LANGUAGE_SCHEMA_ERROR);
    const withoutLanguage = { ...patch };
    delete withoutLanguage.preferredLanguage;
    ({ data, error } = await run(
      NATIONALITY_SPECIALIST_COLS,
      buildRosterPatch(withoutLanguage),
    ));
  }
  if (missingNationality(error)) {
    // Never report success after removing a field the employee explicitly
    // changed. This was why nationality disappeared when the row re-rendered.
    if (patch.nationality !== undefined) {
      throw new Error(NATIONALITY_SCHEMA_ERROR);
    }
    const legacy = { ...patch };
    delete legacy.nationality;
    ({ data, error } = await run(LEGACY_SPECIALIST_COLS, buildRosterPatch(legacy)));
  }
  if (error) throw new Error(error.message);
  return data as unknown as Specialist;
}

// ----------------------------------------------------------------- drivers

export async function listDrivers(
  opts: { activeOnly?: boolean } = {}
): Promise<Driver[]> {
  const supabase = await createServerSupabaseClient();
  let q = supabase
    .from("drivers")
    .select(DRIVER_COLS)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (opts.activeOnly) q = q.eq("is_active", true);
  const { data, error } = await q.order("full_name");
  if (error) throw new Error(error.message);
  return (data ?? []) as Driver[];
}

/** All staff WhatsApp numbers that must never be treated as customer chats. */
export async function listRosterContactPhones(): Promise<string[]> {
  const [specialists, drivers] = await Promise.all([
    listSpecialists(),
    listDrivers(),
  ]);
  return [
    ...new Set(
      [...specialists.map((item) => item.phone), ...drivers.map((item) => item.phone)]
        .map((phone) => phone?.trim() ?? "")
        .filter(Boolean)
    ),
  ];
}

export async function createDriver(
  userId: string,
  fullName: string,
  phone: string
): Promise<Driver> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("drivers")
    .insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      full_name: fullName.trim(),
      phone: phone.trim(),
      created_by: userId,
    })
    .select(DRIVER_COLS)
    .single();
  if (error) throw new Error(error.message);
  return data as Driver;
}

export async function updateDriver(
  id: string,
  patch: RosterPatch
): Promise<Driver> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("drivers")
    .update(buildRosterPatch(patch))
    .eq("id", id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .select(DRIVER_COLS)
    .single();
  if (error) throw new Error(error.message);
  return data as Driver;
}

// ------------------------------------------------------------------ orders

export interface CreateBookingInput {
  conversationId: string;
  /** ISO 8601 with offset — the client converts the datetime-local field. */
  arrivalAt: string;
  customerLocation: string;
  durationMinutes: number;
  tripType: TripType;
  /** Optional. Prices the trip (in the database); null leaves it without cost. */
  districtId?: string | null;
}

/**
 * Create the visit before a specialist or driver is chosen. Both roster FKs
 * are nullable in the shared schema, so a pending row is the booking itself;
 * dispatching it later enriches that same row rather than creating a duplicate.
 */
export async function createBooking(
  userId: string,
  input: CreateBookingInput
): Promise<DriverOrder> {
  const supabase = await createServerSupabaseClient();

  // The conversation supplies the customer's phone — never trust a client value.
  const { data: conv, error: convErr } = await supabase
    .from("conversations")
    .select("id, customer_phone, customer_name")
    .eq("id", input.conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (convErr) throw new Error(convErr.message);
  if (!conv) throw new Error("Conversation not found");

  if (input.districtId) {
    const { data: district } = await getAdminSupabaseClient()
      .from("districts")
      .select("id")
      .eq("id", input.districtId)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .eq("is_active", true)
      .maybeSingle();
    if (!district) throw new Error("DISTRICT_NOT_AVAILABLE");
  }

  // One customer has one operational visit per Riyadh day. Reuse it even when
  // the employee enters another one of its Rekaz services from the inbox.
  const bookingDay = riyadhDayOf(input.arrivalAt);
  const { data: sameDayOrders, error: sameDayOrdersError } = await supabase
    .from("driver_orders")
    .select(ORDER_COLS_WITH_REKAZ)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("conversation_id", input.conversationId)
    .gte("arrival_at", `${bookingDay}T00:00:00+03:00`)
    .lte("arrival_at", `${bookingDay}T23:59:59+03:00`)
    .neq("status", "cancelled")
    .neq("dispatch_state", "cancelled");
  if (sameDayOrdersError) throw new Error(sameDayOrdersError.message);
  const sameDayOrder = (sameDayOrders ?? []).sort((left, right) =>
    operationalOrderScore(right) - operationalOrderScore(left) ||
    String(left.created_at).localeCompare(String(right.created_at)),
  )[0];
  if (sameDayOrder) {
    await snapshotRekazVisitServices({
      orderId: String(sameDayOrder.id),
      customerPhone: String(conv.customer_phone),
      arrivalAt: String(sameDayOrder.arrival_at),
    }).catch((error) =>
      console.error("Failed to snapshot Rekaz visit services", error),
    );
    await clearBookingRequest(input.conversationId).catch(() => {});
    const reused = sameDayOrder as unknown as DriverOrder;
    return coverVisitServices(
      reused,
      await servicesForOrder(reused).catch(() => [] as VisitService[]),
    );
  }

  const { data: created, error: insErr } = await supabase
    .from("driver_orders")
    .insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      conversation_id: input.conversationId,
      specialist_id: null,
      driver_id: null,
      arrival_at: input.arrivalAt,
      customer_location: input.customerLocation.trim(),
      customer_phone: conv.customer_phone as string,
      duration_minutes: input.durationMinutes,
      trip_type: input.tripType,
      price: null,
      // The insert trigger copies the district's fare into `price`.
      ...(input.districtId ? { district_id: input.districtId } : {}),
      status: "pending",
      created_by: userId,
    })
    .select(ORDER_COLS_WITH_RETURN_DRIVER)
    .single();
  if (insErr) throw new Error(insErr.message);

  await snapshotRekazVisitServices({
    orderId: String(created.id),
    customerPhone: String(conv.customer_phone),
    arrivalAt: String(created.arrival_at),
  }).catch((error) =>
    console.error("Failed to snapshot Rekaz visit services", error),
  );

  await clearBookingRequest(input.conversationId).catch(() => {});
  const order = created as DriverOrder;
  return coverVisitServices(
    order,
    await servicesForOrder(order).catch(() => [] as VisitService[]),
  );
}

export class RekazBookingError extends Error {
  /** A specific explanation shown to the employee instead of the generic one. */
  public detail?: string;
  constructor(public readonly code:
    | "RESERVATION_NOT_FOUND"
    | "RESERVATION_CANCELLED"
    | "RESERVATION_NOT_CONFIRMED"
    | "RESERVATION_COMPLETED"
    | "CUSTOMER_PHONE_INVALID"
    | "ORDER_ALREADY_LINKED"
    | "REKAZ_LINK_UNAVAILABLE") {
    super(code);
    this.name = "RekazBookingError";
  }
}

/**
 * Raise the operational order for a Rekaz visit that has none yet.
 *
 * The reservation is read from the normalized `rekaz_reservations` rows rather
 * than from the client, so arrival time, duration and address are the synced
 * values and not something a phone could invent. The order carries the Rekaz
 * source id, which is what later lets the calendar merge the two sides exactly.
 *
 * Creation is deliberately separate from dispatch: this only produces the
 * pending visit. Choosing a specialist and driver still goes through the
 * dispatch preview, where the employee sees and edits the exact messages.
 */
/** The Riyadh calendar day a timestamp falls on — the salon's own day. */
const RIYADH_DAY = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Riyadh",
});
const riyadhDayOf = (iso: string) => RIYADH_DAY.format(new Date(iso));

/**
 * Refuse field dispatch until Rekaz says the customer confirmed. Its green
 * Confirmed state is the operational go-ahead; payment remains in Rekaz and
 * does not block the driver. Called when the operational row is raised and
 * immediately before preview/send, so an older app build cannot bypass it.
 */
async function assertRekazVisitDispatchable(
  client: ReturnType<typeof getAdminSupabaseClient>,
  customerPhone: string,
  arrivalAt: string,
  approvedSourceIds: string[] = [],
): Promise<void> {
  const visitDay = riyadhDayOf(arrivalAt);
  const national = normalizePhone(customerPhone);
  if (!national) return;
  let query = client
    .from("rekaz_reservations")
    .select("source_id,status,payload")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    // Conversations normally store +9665… while Rekaz may store 05… or bare
    // digits. Match the stable national part, as the visit linker does.
    .ilike("customer_phone", `%${national}%`)
    .is("removed_at", null)
    .gte("arrival_at", `${visitDay}T00:00:00+03:00`)
    .lte("arrival_at", `${visitDay}T23:59:59+03:00`);
  // A frozen service list is the exact visit being dispatched. A customer may
  // have another tentative booking later the same day; that unrelated Pending
  // row must not block a confirmed visit (or an extra team for that visit).
  if (approvedSourceIds.length) {
    query = query.in("source_id", approvedSourceIds);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const refusal = rekazDispatchRefusal(
    (data ?? []).map((row) => row.status as string | null),
  );
  if (refusal === "RESERVATION_COMPLETED") {
    const completed = new RekazBookingError("RESERVATION_COMPLETED");
    completed.detail = "الزيارة مكتملة في ركاز — لا يمكن طلب سائق جديد لها";
    throw completed;
  }
  if (refusal === "RESERVATION_NOT_CONFIRMED") {
    const pending = new RekazBookingError("RESERVATION_NOT_CONFIRMED");
    pending.detail =
      "الحجز ما زال طلبًا في ركاز — أكّدي الحجز هناك أولًا";
    throw pending;
  }
}

/** One booked service inside a visit, in the order it will be performed. */
export interface VisitService {
  name: string;
  startsAt: string;
  minutes: number;
  sourceId?: string | null;
  /** Row id, so a split can name the service it is assigning. */
  id?: string | null;
  /**
   * Who performs it, when two specialists share the visit. Null means the
   * whole team — which is every service until a split is chosen, and stays
   * the meaning for orders raised before splitting existed.
   */
  assignedSpecialistId?: string | null;
  /** Who Rekaz books it for. Filled in while a dispatch is being prepared. */
  providers?: string[];
}

interface RekazVisitService extends VisitService {
  sourceId: string;
  sourcePayload: Record<string, unknown>;
}

/**
 * The services of one visit: every live Rekaz service for the same customer on
 * the same Riyadh day, in the order it will be performed. Rekaz can create a
 * different order id for each service, while Kiara sends one specialist and
 * one driver for the customer's whole visit.
 */
async function rekazVisitServices(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  customerPhone: string,
  arrivalAt: string,
): Promise<RekazVisitService[]> {
  const national = normalizePhone(customerPhone);
  if (!national) return [];
  const day = riyadhDayOf(arrivalAt);
  const { data } = await admin
    .from("rekaz_reservations")
    .select("source_id, arrival_at, payload, status, removed_at")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .ilike("customer_phone", `%${national}%`)
    .is("removed_at", null)
    .gte("arrival_at", `${day}T00:00:00+03:00`)
    .lte("arrival_at", `${day}T23:59:59+03:00`);
  if (!data?.length) return [];

  return data
    .filter((row) => row.status !== "Cancelled")
    .map((row) => {
      const payload = row.payload as
        | { durationMinutes?: number; service?: string }
        | null;
      return {
        sourceId: String(row.source_id),
        sourcePayload: (payload ?? {}) as Record<string, unknown>,
        name: (payload?.service ?? "").trim(),
        startsAt: String(row.arrival_at),
        minutes: Math.max(Number(payload?.durationMinutes) || 0, 0),
      };
    })
    .filter((svc) => Number.isFinite(Date.parse(svc.startsAt)))
    .filter((svc) => riyadhDayOf(svc.startsAt) === day)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

/**
 * Freeze the complete Rekaz visit on the operational order. This is explicit
 * application work rather than relying only on the database insert trigger:
 * orders created from a conversation have no Rekaz source id at insert time,
 * and older production databases may have the snapshot table without the
 * trigger. The live lookup still powers the preview fallback if this optional
 * persistence step is unavailable during a rolling deploy.
 */
async function snapshotRekazVisitServices(input: {
  orderId: string;
  customerPhone: string;
  arrivalAt: string;
}): Promise<void> {
  const admin = getAdminSupabaseClient();
  const services = await rekazVisitServices(
    admin,
    input.customerPhone,
    input.arrivalAt,
  );
  if (!services.length) return;

  const rows = services.map((service) => ({
    restaurant_id: KIARA_RESTAURANT_ID,
    order_id: input.orderId,
    source_id: service.sourceId,
    source_payload: service.sourcePayload,
    name: service.name || "خدمة",
    minutes: Math.min(Math.max(service.minutes || 60, 1), 480),
    starts_at: service.startsAt,
  }));
  const { error } = await admin.from("order_visit_services").upsert(rows, {
    onConflict: "restaurant_id,source_id",
    ignoreDuplicates: true,
  });
  if (error) throw new Error(error.message);

  // Manual orders become durable Rekaz-linked visits too. Ignore a uniqueness
  // race here: the same-day order lookup remains the authority for reuse, and
  // the frozen service rows above are already enough for message composition.
  const { error: linkError } = await admin
    .from("driver_orders")
    .update({ rekaz_source_id: services[0].sourceId })
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("id", input.orderId)
    .is("rekaz_source_id", null);
  if (linkError && linkError.code !== "23505") throw new Error(linkError.message);
}

/**
 * Arrival to end for one day's services, falling back to the single
 * reservation when it carries no order id (or the lookup turns up nothing,
 * which must never block raising the order).
 *
 * Kiara sends one specialist with one driver for the whole home visit. Rekaz
 * may give several service rows the same or overlapping times, but they are
 * still performed sequentially by that one specialist. Start each service at
 * the later of its scheduled time and the previous service's finish, which
 * counts every service while preserving any genuine gaps in the schedule.
 */
async function rekazVisitSpan(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  customerPhone: string,
  arrivalAt: string,
  durationMinutes: number
): Promise<{ startsAt: string; minutes: number; services: VisitService[] }> {
  const own = Number.isFinite(durationMinutes) && durationMinutes > 0
    ? durationMinutes
    : 60;
  const alone = { startsAt: arrivalAt, minutes: own, services: [] as VisitService[] };

  const services = await rekazVisitServices(admin, customerPhone, arrivalAt);
  if (!services.length) return alone;

  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const svc of services) {
    const scheduledStart = Date.parse(svc.startsAt);
    start = Math.min(start, scheduledStart);
    const serviceStart = Math.max(scheduledStart, end);
    end = serviceStart + svc.minutes * 60_000;
  }
  if (!Number.isFinite(start) || end <= start) return alone;

  return {
    startsAt: new Date(start).toISOString(),
    minutes: Math.round((end - start) / 60_000),
    services,
  };
}

/**
 * Minutes from the first service's start to the last one's end, with every
 * service performed back to back by the one specialist — the same rule as
 * {@link rekazVisitSpan}. Zero when there are no timed services.
 */
function servicesSpanMinutes(services: VisitService[]): number {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const svc of [...services].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))) {
    const scheduledStart = Date.parse(svc.startsAt);
    if (!Number.isFinite(scheduledStart)) continue;
    start = Math.min(start, scheduledStart);
    end = Math.max(scheduledStart, end) + Math.max(svc.minutes || 0, 0) * 60_000;
  }
  return Number.isFinite(start) && end > start ? Math.round((end - start) / 60_000) : 0;
}

/**
 * Stretch a not-yet-sent order to cover every service of its visit.
 *
 * An order raised from the chat keeps the duration typed into the booking
 * sheet — an hour by default — while the visit may be two one-hour massages.
 * The services list then named both but the driver and the specialist were
 * told "ساعة", and the pickup was planned an hour early. Only ever lengthens:
 * a longer duration the employee chose on purpose is left alone, and sent
 * work keeps the timing everyone already confirmed.
 */
async function coverVisitServices<T extends Pick<DriverOrder, "id" | "duration_minutes" | "status"> & {
  sent_at?: string | null;
}>(order: T, services: VisitService[]): Promise<T> {
  if (order.status !== "pending" || order.sent_at) return order;
  const covered = Math.min(servicesSpanMinutes(services), 480);
  if (covered <= order.duration_minutes) return order;
  const { error } = await getAdminSupabaseClient()
    .from("driver_orders")
    .update({ duration_minutes: covered, updated_at: new Date().toISOString() })
    .eq("id", order.id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("status", "pending")
    .is("sent_at", null);
  if (error) {
    console.error("[dispatch] Could not extend the order to its services", error.message);
    return order;
  }
  return { ...order, duration_minutes: covered };
}

/** Approved services, including manual additions and linked Rekaz reservations. */
export async function servicesForOrder(
  order: Pick<DriverOrder, "id" | "rekaz_source_id" | "arrival_at"> & {
    customer_phone?: string;
  },
): Promise<VisitService[]> {
  // Read the approved snapshot first. It freezes the agreed visit even if
  // Rekaz changes after dispatch.
  const admin = getAdminSupabaseClient();
  const { data, error } = await admin.from("order_visit_services")
    .select("id, source_id, name, starts_at, minutes, assigned_specialist_id")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("order_id", order.id).order("starts_at");
  // The snapshot table was added after initial production deployments. Its
  // absence must not suppress the Rekaz fallback below for older databases.
  const snapshotUnavailable =
    error?.code === "PGRST205" ||
    /order_visit_services|schema cache/i.test(error?.message ?? "");
  if (error && !snapshotUnavailable) throw new Error(error.message);
  const approved = (data ?? []).map((row) => ({
    id: row.id as string,
    sourceId: row.source_id,
    name: row.name,
    startsAt: row.starts_at,
    minutes: row.minutes,
    assignedSpecialistId: (row.assigned_specialist_id as string | null) ?? null,
  }));
  if (approved.length) return approved;

  // Conversation-created orders used to have no Rekaz link at all. The phone
  // and Riyadh day are the business visit key: one specialist performs every
  // service the customer booked for that home visit.
  if (order.customer_phone) {
    return rekazVisitServices(admin, order.customer_phone, order.arrival_at);
  }
  if (!order.rekaz_source_id) return approved;

  // Orders created before the snapshot trigger was deployed can still have a
  // Rekaz link but no captured rows. Use the linked booking only for this
  // preview fallback, so the specialist sees the service plan rather than an
  // empty message; newly created orders continue to use their frozen snapshot.
  const { data: anchor, error: anchorError } = await admin
    .from("rekaz_reservations")
    .select("customer_phone")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("source_id", order.rekaz_source_id)
    .is("removed_at", null)
    .maybeSingle();
  if (anchorError) throw new Error(anchorError.message);
  return anchor?.customer_phone
    ? rekazVisitServices(admin, String(anchor.customer_phone), order.arrival_at)
    : [];
}

/**
 * The additional team's order intentionally has no Rekaz link: the source
 * reservation is already owned by the original operational order. Its service
 * plan nevertheless must be the original order's frozen plan, not every live
 * booking the same customer happens to have later that day.
 */
async function extraTeamSourceOrder(orderId: string): Promise<DriverOrder | null> {
  const admin = getAdminSupabaseClient();
  const { data: event, error: eventError } = await admin
    .from("operation_events")
    .select("payload")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("aggregate_type", "driver_order")
    .eq("aggregate_id", orderId)
    .eq("event_type", "driver_order.extra_team_created")
    .order("occurred_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (eventError || !event) return null;
  const sourceOrderId = (event.payload as { source_order_id?: unknown } | null)
    ?.source_order_id;
  if (typeof sourceOrderId !== "string" || !sourceOrderId) return null;
  const { data: source, error: sourceError } = await admin
    .from("driver_orders")
    .select(ORDER_COLS)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("id", sourceOrderId)
    .maybeSingle();
  if (sourceError || !source) return null;
  return source as DriverOrder;
}

async function servicesForDispatchOrder(order: DriverOrder): Promise<VisitService[]> {
  const source = await extraTeamSourceOrder(order.id);
  return servicesForOrder(source ?? order);
}

/**
 * Hand a Rekaz reservation back after its order was cancelled.
 *
 * A cancelled order kept its booking claimed twice over: through the unique
 * `driver_orders_rekaz_source_key` link, and through the `order_visit_services`
 * rows the capture trigger froze onto it — the trigger refuses a new order with
 * `RESERVATION_ALREADY_LINKED` while another order still holds those rows.
 * Neither claim could be cleared from the app, so raising the visit again only
 * ever answered "تم إنشاء طلب لهذا الحجز بالفعل — حدّثي التقويم" and the
 * customer could not be dispatched at all.
 *
 * A cancelled order has no further claim on the booking. It keeps its own row
 * and history; it gives up the link and the frozen service list, which only
 * describe work that is no longer happening. Live orders are never touched, so
 * a genuine double-raise still fails.
 *
 * A sent order on an earlier day is released too, more gently: see
 * `claimRelease` in `@/lib/rekaz-claim`. Its trip already happened, so it keeps
 * its service list as history and only stops pointing at the reservation.
 *
 * Returns true when something was released, so the caller can retry its insert.
 */
async function releaseStaleRekazClaim(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  sourceIds: string[],
): Promise<boolean> {
  const [linked, captured] = await Promise.all([
    admin
      .from("driver_orders")
      .select("id")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .in("rekaz_source_id", sourceIds),
    admin
      .from("order_visit_services")
      .select("order_id")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .in("source_id", sourceIds),
  ]);
  if (linked.error) {
    console.error("[dispatch] Could not read the Rekaz link", linked.error.message);
    return false;
  }
  const candidateIds = new Set<string>((linked.data ?? []).map((row) => String(row.id)));
  // The capture trigger is keyed on the service rows, which may sit on an order
  // whose own link was already cleared.
  for (const row of captured.data ?? []) candidateIds.add(String(row.order_id));
  if (!candidateIds.size) return false;

  const { data: orders, error: ordersError } = await admin
    .from("driver_orders")
    .select("id, status, dispatch_state, arrival_at")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .in("id", [...candidateIds]);
  if (ordersError) {
    console.error("[dispatch] Could not read the blocking orders", ordersError.message);
    return false;
  }
  const now = new Date();
  const releases = (orders ?? []).map((row) => ({
    id: String(row.id),
    release: claimRelease(row as Parameters<typeof claimRelease>[0], now),
  }));
  const cancelledIds = releases.filter((r) => r.release === "cancelled").map((r) => r.id);
  const pastIds = releases.filter((r) => r.release === "past").map((r) => r.id);
  if (!cancelledIds.length && !pastIds.length) return false;

  const stamp = new Date().toISOString();
  const writes: PromiseLike<{ error: { message: string } | null }>[] = [
    admin
      .from("driver_orders")
      .update({ rekaz_source_id: null, updated_at: stamp })
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .in("id", [...cancelledIds, ...pastIds])
      .in("rekaz_source_id", sourceIds),
  ];
  if (cancelledIds.length) {
    writes.push(
      admin
        .from("order_visit_services")
        .delete()
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("order_id", cancelledIds),
    );
  }
  if (pastIds.length) {
    // Keep the services the visit actually had; only this reservation's row
    // stops claiming the id, so the new order can capture it afresh.
    writes.push(
      admin
        .from("order_visit_services")
        .update({ source_id: null })
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("order_id", pastIds)
        .in("source_id", sourceIds),
    );
  }
  const results = await Promise.all(writes);
  const failed = results.find((result) => result.error);
  if (failed?.error) {
    console.error("[dispatch] Could not release a stale Rekaz claim", failed.error.message);
    return false;
  }
  return true;
}

const BLOCKING_DAY_FMT = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "Asia/Riyadh",
});

/**
 * The order standing between this reservation and a new one.
 *
 * A booking moved to another day is the case that reaches here: the visit for
 * the new day finds no order (the existing one is filed under the old date),
 * tries to insert, and is refused by the reservation's unique link. Saying
 * "حدّثي التقويم" to that is useless — no refresh will ever clear it — so name
 * the day the order is actually on, which is where she can fix it.
 */
async function blockingOrderFor(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  sourceIds: string[],
): Promise<{ id: string; arrival_at: string; status: string } | null> {
  const { data: linked } = await admin
    .from("driver_orders")
    .select("id, arrival_at, status")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .in("rekaz_source_id", sourceIds)
    .limit(1);
  if (linked?.length) return linked[0] as { id: string; arrival_at: string; status: string };

  const { data: captured } = await admin
    .from("order_visit_services")
    .select("order_id")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .in("source_id", sourceIds)
    .limit(1);
  if (!captured?.length) return null;
  const { data: order } = await admin
    .from("driver_orders")
    .select("id, arrival_at, status")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("id", captured[0].order_id as string)
    .maybeSingle();
  return (order as { id: string; arrival_at: string; status: string } | null) ?? null;
}

/**
 * Every reservation the capture trigger will claim for a new order: the tapped
 * one plus its Rekaz-order siblings on the visit's Riyadh day.
 *
 * Checking only the tapped id missed the common case of a moved package. Dina's
 * four services were moved from 26 to 27 October; yesterday's sent order still
 * held three of them, so tapping the fourth was refused on a sibling's claim
 * that nothing went looking for — and she got "حدّثي التقويم", which no
 * refresh could ever fix.
 */
async function visitSourceIds(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  sourceId: string,
  visitStartsAt: string,
): Promise<string[]> {
  const ids = new Set([sourceId]);
  const { data: anchor } = await admin
    .from("rekaz_reservations")
    .select("source_order_id")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("source_id", sourceId)
    .maybeSingle();
  if (!anchor?.source_order_id) return [...ids];
  const { data: siblings } = await admin
    .from("rekaz_reservations")
    .select("source_id, arrival_at")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("source_order_id", anchor.source_order_id)
    .is("removed_at", null)
    .neq("status", "Cancelled");
  const day = riyadhDayOf(visitStartsAt);
  for (const row of siblings ?? []) {
    if (riyadhDayOf(String(row.arrival_at)) === day) ids.add(String(row.source_id));
  }
  return [...ids];
}

export async function createBookingFromReservation(
  userId: string,
  sourceId: string,
  intent: ReservationOrderIntent = "dispatch",
): Promise<DriverOrder> {
  const admin = getAdminSupabaseClient();

  const { data: reservation, error: resErr } = await admin
    .from("rekaz_reservations")
    .select(
      "source_id, arrival_at, customer_phone, customer_name, status, payload, removed_at",
    )
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("source_id", sourceId)
    .maybeSingle();
  if (resErr) throw new Error(resErr.message);
  if (!reservation || reservation.removed_at) {
    throw new RekazBookingError("RESERVATION_NOT_FOUND");
  }
  if (reservation.status === "Cancelled") {
    throw new RekazBookingError("RESERVATION_CANCELLED");
  }

  const payload = (reservation.payload ?? {}) as {
    durationMinutes?: number;
    location?: { label?: string; lat?: number; lng?: number } | null;
    service?: string;
    providers?: string[];
  };
  const phone = String(reservation.customer_phone ?? "");
  // Only «طلب سائق» needs Rekaz's go-ahead here. Opening a visit (to set its
  // district after the service, say) raises the same pending row and sends
  // nothing; preview and send still run this check, so no driver can be sent
  // for a completed or unconfirmed visit through the order it opens.
  if (intent === "dispatch") {
    await assertRekazVisitDispatchable(admin, phone, String(reservation.arrival_at));
  }

  // Every same-day service for this customer is one visit, even when Rekaz
  // assigns a different order id to each service. The driver is planned around
  // the whole stay, not only the service card that happened to be tapped.
  const visit = await rekazVisitSpan(
    admin,
    phone,
    String(reservation.arrival_at),
    Number(payload.durationMinutes)
  );

  // Every order still hangs off a conversation, but a Rekaz booking is not
  // allowed to depend on one already existing: raising the visit is an
  // operational act, and the customer may never have written on WhatsApp.
  //
  // The match is on the national part rather than the stored string. Threads
  // are kept as `+9665…` while Rekaz hands back anything from `05…` to bare
  // digits, and the previous exact comparison normalized one side only — so it
  // matched nothing at all, and even customers with a live chat were turned
  // away with "لا توجد محادثة واتساب بهذا الرقم".
  const national = normalizePhone(phone);
  if (!national) throw new RekazBookingError("CUSTOMER_PHONE_INVALID");
  const { data: matched, error: convErr } = await admin
    .from("conversations")
    .select("id, customer_phone")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .ilike("customer_phone", `%${national}%`)
    .order("last_message_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (convErr) throw new Error(convErr.message);

  // No thread yet: open an empty one under her Rekaz name, exactly as the web
  // schedule's طلب سائق already does. The salon writes to her from it later
  // — the order is not held up waiting for her to message first.
  const opened = matched
    ? null
    : await findOrCreateConversation(
        phone,
        String(reservation.customer_name ?? "").trim() || null,
      );
  // A thread the salon opens before she has written has no inbound to say which
  // number she used, so it belongs to whichever number Kiara operates on now.
  if (opened?.is_new) {
    await rememberConversationTransport(opened.id, defaultOutboundProvider());
  }
  const conversation = matched ?? {
    id: opened!.id,
    customer_phone: phone,
  };

  // Older builds could raise one operational row for each Rekaz service.
  // Reuse the strongest live row for this customer's day so tapping any other
  // service never creates another card for the same home visit.
  const operationalVisitDay = riyadhDayOf(visit.startsAt);
  const { data: existingVisits, error: existingVisitError } = await admin
    .from("driver_orders")
    .select(ORDER_COLS_WITH_REKAZ)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .ilike("customer_phone", `%${national}%`)
    .gte("arrival_at", `${operationalVisitDay}T00:00:00+03:00`)
    .lte("arrival_at", `${operationalVisitDay}T23:59:59+03:00`)
    .neq("status", "cancelled")
    .neq("dispatch_state", "cancelled");
  if (existingVisitError) throw new Error(existingVisitError.message);

  const existingVisit = (existingVisits ?? []).sort((left, right) =>
    operationalOrderScore(right) - operationalOrderScore(left) ||
      String(left.created_at).localeCompare(String(right.created_at)),
  )[0];
  if (existingVisit) {
    // A not-yet-dispatched row is safe to bring up to the complete visit span.
    // Sent work keeps its confirmed timing; the calendar still collapses all
    // of its Rekaz services into this one operational record.
    if (existingVisit.status === "pending" && !existingVisit.sent_at) {
      const { data: refreshed, error: refreshError } = await admin
        .from("driver_orders")
        .update({
          arrival_at: visit.startsAt,
          duration_minutes: Math.min(Math.max(visit.minutes, 5), 480),
          updated_at: new Date().toISOString(),
        })
        .eq("id", existingVisit.id)
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .select(ORDER_COLS_WITH_REKAZ)
        .single();
      if (refreshError) throw new Error(refreshError.message);
      await snapshotRekazVisitServices({
        orderId: String(refreshed.id),
        customerPhone: phone,
        arrivalAt: String(refreshed.arrival_at),
      }).catch((error) =>
        console.error("Failed to snapshot Rekaz visit services", error),
      );
      await clearBookingRequest(conversation.id).catch(() => {});
      return refreshed as unknown as DriverOrder;
    }
    await snapshotRekazVisitServices({
      orderId: String(existingVisit.id),
      customerPhone: phone,
      arrivalAt: String(existingVisit.arrival_at),
    }).catch((error) =>
      console.error("Failed to snapshot Rekaz visit services", error),
    );
    await clearBookingRequest(conversation.id).catch(() => {});
    return existingVisit as unknown as DriverOrder;
  }

  // Where she actually is — never what she booked.
  //
  // This used to fall back to the service name, and since almost no Rekaz
  // booking carries a location that is what nearly every raised order got:
  // "📍 موقع الزبونة: مساج اخشاب 60د" went out to the driver over WhatsApp as
  // if it were an address. Rekaz's own labels are no better on their own —
  // "المنزل", "الشقه رقم واحد" — so the coordinates beside them, which this
  // code used to discard, are the part that gets a car to the door.
  const location =
    rekazLocationValue(payload.location) ??
    (await findSharedLocationInConversation(admin, conversation.id))?.value ??
    LOCATION_UNSET;
  const durationMinutes = Math.min(Math.max(visit.minutes, 5), 480);

  // Rekaz already records who performs the service. Carry that assignment
  // into the driver order so the confirmation screen opens with the correct
  // specialist instead of asking the employee to remember her a second time.
  // Only an exact normalized roster match is safe to assign automatically.
  const rekazProviderName = payload.providers?.find((name) => name.trim())?.trim();
  let rekazSpecialistId: string | null = null;
  if (rekazProviderName) {
    const { data: roster } = await admin
      .from("specialists")
      .select("id, full_name")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .eq("is_active", true);
    const normalizedProvider = normalizeRosterName(rekazProviderName);
    rekazSpecialistId =
      roster?.find(
        (specialist) =>
          normalizeRosterName(String(specialist.full_name)) === normalizedProvider,
      )?.id ?? null;
  }

  const insertOrder = () =>
    admin
      .from("driver_orders")
      .insert({
        restaurant_id: KIARA_RESTAURANT_ID,
        conversation_id: conversation.id,
        specialist_id: rekazSpecialistId,
        driver_id: null,
        arrival_at: visit.startsAt,
        customer_location: location,
        customer_phone: conversation.customer_phone as string,
        duration_minutes: durationMinutes,
        trip_type: "round_trip",
        price: null,
        status: "pending",
        created_by: userId,
        rekaz_source_id: sourceId,
      })
      .select(ORDER_COLS_WITH_REKAZ)
      .single();

  let { data: created, error: insErr } = await insertOrder();
  // The live visit was already ruled out above, so a refusal here is either a
  // cancelled order still holding the reservation — release it and try once
  // more — or two employees tapping "طلب سائق" at the same moment. The unique
  // link fails as 23505; the capture trigger raises RESERVATION_ALREADY_LINKED.
  const blockedByStaleClaim =
    insErr?.code === "23505" || /RESERVATION_ALREADY_LINKED/.test(insErr?.message ?? "");
  const claimIds = blockedByStaleClaim
    ? await visitSourceIds(admin, sourceId, visit.startsAt)
    : [sourceId];
  if (blockedByStaleClaim && (await releaseStaleRekazClaim(admin, claimIds))) {
    ({ data: created, error: insErr } = await insertOrder());
  }

  // Still blocked: a live order holds this booking, and it is not on the day
  // the visit now sits on — the booking was moved in Rekaz after the order was
  // raised. An order nobody has been told about yet can simply follow the
  // booking to its new day; one already sent belongs to a driver and a
  // specialist who agreed a time, so that one is the employee's call.
  if (insErr && blockedByStaleClaim) {
    const blocking = await blockingOrderFor(admin, claimIds);
    if (blocking && blocking.status === "pending") {
      const { data: moved, error: moveError } = await admin
        .from("driver_orders")
        .update({
          arrival_at: visit.startsAt,
          duration_minutes: durationMinutes,
          updated_at: new Date().toISOString(),
        })
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .eq("id", blocking.id)
        .eq("status", "pending")
        .is("sent_at", null)
        .select(ORDER_COLS_WITH_REKAZ)
        .maybeSingle();
      if (!moveError && moved) {
        await clearBookingRequest(conversation.id).catch(() => {});
        return moved as unknown as DriverOrder;
      }
    }
    if (blocking) {
      const error = new RekazBookingError("ORDER_ALREADY_LINKED");
      error.detail = `هذا الحجز مرتبط بطلب يوم ${BLOCKING_DAY_FMT.format(
        new Date(blocking.arrival_at),
      )}${blocking.status === "sent" ? " تم إرساله" : ""}. افتحي ذلك الطلب وعدّلي موعده بدل إنشاء طلب جديد.`;
      throw error;
    }
  }

  if (insErr) {
    // The partial unique index is the race barrier: two employees tapping
    // "طلب سائق" on the same visit produce one order, not two.
    if (insErr.code === "23505" || /RESERVATION_ALREADY_LINKED/.test(insErr.message ?? "")) {
      throw new RekazBookingError("ORDER_ALREADY_LINKED");
    }
    if (missingRekazLink(insErr)) throw new RekazBookingError("REKAZ_LINK_UNAVAILABLE");
    throw new Error(insErr.message);
  }
  if (!created) throw new Error("تعذّر إنشاء الطلب");

  await snapshotRekazVisitServices({
    orderId: String(created.id),
    customerPhone: phone,
    arrivalAt: String(created.arrival_at),
  }).catch((error) =>
    console.error("Failed to snapshot Rekaz visit services", error),
  );

  await clearBookingRequest(conversation.id).catch(() => {});
  return created as unknown as DriverOrder;
}

function normalizeRosterName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLocaleLowerCase("ar");
}

/**
 * A Rekaz booking's location as one line: her label plus a maps link built
 * from the coordinates, in the "label — url" shape the rest of the app already
 * uses for a location shared over WhatsApp.
 */
function rekazLocationValue(
  location: { label?: string; lat?: number; lng?: number } | null | undefined,
): string | null {
  if (!location) return null;
  const label = location.label?.trim() ?? "";
  const url =
    Number.isFinite(location.lat) && Number.isFinite(location.lng)
      ? `https://www.google.com/maps/search/?api=1&query=${location.lat},${location.lng}`
      : null;
  return [label, url].filter(Boolean).join(" — ") || null;
}

export interface DispatchBookingInput {
  specialistId: string;
  secondSpecialistId?: string | null;
  /** Persisted before the messages are composed — see {@link ServiceAssignments}. */
  serviceAssignments?: ServiceAssignments | null;
  driverId: string;
  /**
   * The customer's address, settled here rather than left to the edit sheet.
   * A Rekaz booking arrives with none, and the placeholder used to ride into
   * the driver's instructions as if it were a place.
   */
  customerLocation: string;
  /** Exact final note bodies confirmed by the employee, as the app shows them. */
  driverMessage: string;
  specialistMessage: string;
  expectedVersion: number;
  idempotencyKey: string;
  actor: OperationsActor;
  /** Rekaz does not carry this dispatch-only choice. */
  tripType?: TripType;
  /** Optional. Prices the trip; without it the order goes out with no cost. */
  districtId?: string | null;
  /** Optional staff note included in the translated specialist message. */
  specialistNote?: string;
  /**
   * A recorded note for the specialist, stored alongside her written one and
   * played back inside her app. Some things are faster said than typed — and a
   * specialist who reads little Arabic follows a voice far better than text.
   */
  specialistVoice?: {
    base64: string;
    contentType: string;
    filename?: string | null;
  };
  /**
   * A photo of the customer's door, for the driver. A pin drops him on the
   * street; this tells him which gate is hers.
   */
  doorPhoto?: {
    base64: string;
    contentType: string;
    filename?: string | null;
  };
}

/**
 * Who performs what, keyed by `order_visit_services.id`. Only meaningful with a
 * second specialist: one specialist performs the whole visit, so there is
 * nothing to divide. An empty map leaves every service with the team, which is
 * how every visit dispatched before splitting existed still reads.
 */
export type ServiceAssignments = Record<string, string>;

export interface DispatchPreviewInput {
  specialistId: string;
  secondSpecialistId?: string | null;
  serviceAssignments?: ServiceAssignments | null;
  driverId: string;
  /** The address as it stands in the form, so the preview quotes what will send. */
  customerLocation?: string;
  tripType?: TripType;
  specialistNote?: string;
  driverMessage?: string;
  /** Rekaz bookings the employee chose to add to this visit from the preview. */
  addServiceSourceIds?: string[];
}

export interface DispatchPreview {
  driverMessage: string;
  specialistMessage: string;
  specialistLanguage: string;
  automaticAdditions: string[];
  /** Differences from Rekaz and gaps in the text, to read before sending. */
  notices: string[];
  /** Confirmed bookings that day which this order does not include. */
  missingServices: MissingService[];
}

/**
 * Does this order exist for the tenant?
 *
 * This is the whole authorization rule for acting on an order. Orders used to
 * be gated on the conversation behind them, which meant a chat routed to one
 * employee took her visits out of everyone else's schedule — including the
 * colleague covering her shift. Reading a chat is hers; the driver run is the
 * floor's.
 */
export async function orderExists(id: string): Promise<boolean> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("driver_orders")
    .select("id")
    .eq("id", id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean(data);
}

/** The conversation an order hangs off, for the surfaces that read the chat
 * itself rather than the operational row. */
export async function getOrderConversationId(id: string): Promise<string | null> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("driver_orders")
    .select("conversation_id")
    .eq("id", id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.conversation_id as string | undefined) ?? null;
}

const REKAZ_STATE_COLS = "source_id, arrival_at, payload, status, removed_at";

function rekazStateOf(row: Record<string, unknown>): RekazServiceState {
  const payload = (row.payload ?? {}) as {
    service?: string;
    durationMinutes?: number;
    providers?: unknown;
  };
  return {
    sourceId: String(row.source_id),
    name: (payload.service ?? "").trim(),
    minutes: Math.min(Math.max(Number(payload.durationMinutes) || 0, 0), 480),
    startsAt: String(row.arrival_at),
    status: (row.status as string | null) ?? null,
    removed: Boolean(row.removed_at),
    providers: Array.isArray(payload.providers)
      ? payload.providers.filter((name): name is string => typeof name === "string" && Boolean(name.trim()))
      : [],
  };
}

/** Attach who Rekaz books each service for. Never blocks a dispatch. */
async function withRekazProviders(services: VisitService[]): Promise<VisitService[]> {
  const sourceIds = services
    .map((service) => service.sourceId)
    .filter((id): id is string => Boolean(id));
  if (!sourceIds.length) return services;
  const { data, error } = await getAdminSupabaseClient()
    .from("rekaz_reservations")
    .select(REKAZ_STATE_COLS)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .in("source_id", sourceIds);
  if (error) {
    console.error("[dispatch] Could not read Rekaz specialists", error.message);
    return services;
  }
  const providers = new Map(
    (data ?? []).map((row) => [String(row.source_id), rekazStateOf(row).providers]),
  );
  return services.map((service) => ({
    ...service,
    providers: service.sourceId ? providers.get(service.sourceId) ?? [] : [],
  }));
}

/**
 * Bring an unsent visit's saved services up to date with Rekaz.
 *
 * The list is saved when the order is raised, often the evening before, and
 * was then sent as it stood: a service booked in between was missing from the
 * specialist's message. Changes and cancellations are applied here; a booking
 * the order never had is only offered, because the same customer can have a
 * second, separate visit that day.
 */
async function syncVisitWithRekaz(
  order: DriverOrder,
  services: VisitService[],
  addSourceIds: string[],
): Promise<{ services: VisitService[]; missing: MissingService[]; notices: string[] }> {
  const unchanged = { services, missing: [], notices: [] };
  const saved = services.filter((service) => service.id);
  if (!saved.length || order.status !== "pending") return unchanged;

  const admin = getAdminSupabaseClient();
  const sourceIds = saved
    .map((service) => service.sourceId)
    .filter((id): id is string => Boolean(id));
  const national = normalizePhone(order.customer_phone);
  const day = riyadhDayOf(order.arrival_at);
  const [live, sameDay] = await Promise.all([
    sourceIds.length
      ? admin
          .from("rekaz_reservations")
          .select(REKAZ_STATE_COLS)
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .in("source_id", sourceIds)
      : Promise.resolve({ data: [], error: null }),
    national
      ? admin
          .from("rekaz_reservations")
          .select(REKAZ_STATE_COLS)
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .ilike("customer_phone", `%${national}%`)
          .is("removed_at", null)
          .gte("arrival_at", `${day}T00:00:00+03:00`)
          .lte("arrival_at", `${day}T23:59:59+03:00`)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (live.error) throw new Error(live.error.message);
  if (sameDay.error) throw new Error(sameDay.error.message);

  let unclaimed = (sameDay.data ?? [])
    .map(rekazStateOf)
    .filter((row) => !sourceIds.includes(row.sourceId));
  if (unclaimed.length) {
    const { data: claimed, error } = await admin
      .from("order_visit_services")
      .select("source_id")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .in("source_id", unclaimed.map((row) => row.sourceId));
    if (error) throw new Error(error.message);
    const taken = new Set((claimed ?? []).map((row) => String(row.source_id)));
    unclaimed = unclaimed.filter((row) => !taken.has(row.sourceId));
  }

  const plan = reconcileVisit({
    arrivalAt: order.arrival_at,
    saved,
    live: (live.data ?? []).map(rekazStateOf),
    unclaimed,
  });
  const added = plan.missing.filter((service) => addSourceIds.includes(service.sourceId));
  const payloads = new Map(
    [...(live.data ?? []), ...(sameDay.data ?? [])].map((row) => [String(row.source_id), row.payload]),
  );

  const writes = [
    ...plan.update.map((service) =>
      admin
        .from("order_visit_services")
        .update({
          name: service.name.slice(0, 300),
          minutes: service.minutes,
          starts_at: service.startsAt,
          source_payload: payloads.get(String(service.sourceId)),
        })
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .eq("order_id", order.id)
        .eq("id", String(service.id)),
    ),
    ...(plan.remove.length
      ? [
          admin
            .from("order_visit_services")
            .delete()
            .eq("restaurant_id", KIARA_RESTAURANT_ID)
            .eq("order_id", order.id)
            .in("id", plan.remove.map((service) => String(service.id))),
        ]
      : []),
    ...(added.length
      ? [
          admin.from("order_visit_services").insert(
            added.map((service) => ({
              restaurant_id: KIARA_RESTAURANT_ID,
              order_id: order.id,
              source_id: service.sourceId,
              source_payload: payloads.get(service.sourceId),
              name: service.name.slice(0, 300),
              minutes: Math.max(service.minutes || 60, 1),
              starts_at: service.startsAt,
            })),
          ),
        ]
      : []),
  ];
  if (!writes.length) return { services, missing: plan.missing, notices: plan.notices };
  for (const { error } of await Promise.all(writes)) {
    if (error) throw new Error(error.message);
  }

  const refreshed = await servicesForOrder(order);
  // A visit that was exactly as long as its services shrinks with them. A
  // length the employee typed herself is left alone, as everywhere else.
  const before = Math.min(servicesSpanMinutes(services), 480);
  const after = Math.min(servicesSpanMinutes(refreshed), 480);
  if (order.duration_minutes === before && after > 0 && after < before) {
    const { error } = await admin
      .from("driver_orders")
      .update({ duration_minutes: after, updated_at: new Date().toISOString() })
      .eq("id", order.id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .eq("status", "pending")
      .is("sent_at", null);
    if (error) console.error("[dispatch] Could not shorten the visit", error.message);
    else order.duration_minutes = after;
  }
  return {
    services: refreshed,
    missing: plan.missing.filter((service) => !addSourceIds.includes(service.sourceId)),
    notices: plan.notices,
  };
}

/**
 * Assign a specialist and driver to an existing booking and attach both notes.
 * The specialist's copy is translated to her preferred language when configured;
 * the driver's is the dispatch copy. Both are read in the app, not sent.
 */
type DispatchContext = {
  order: DriverOrder;
  tripType: TripType;
  /** The day's booked services, in order. Empty for a non-Rekaz booking. */
  services: VisitService[];
  /** The address the dispatch will commit — the form's, or the stored one. */
  customerLocation: string;
  price: number | null;
  specialist: {
    id: string;
    full_name: string;
    phone: string | null;
    nationality?: string | null;
    preferred_language?: string | null;
  };
  secondSpecialist: {
    id: string;
    full_name: string;
    phone: string | null;
    nationality?: string | null;
    preferred_language?: string | null;
  } | null;
  driver: { id: string; full_name: string; phone: string | null };
  customerName: string | null;
  /** What the employee should read before sending. */
  notices: string[];
  missingServices: MissingService[];
};

async function loadDispatchContext(
  id: string,
  input: Pick<
    DispatchPreviewInput,
    | "specialistId"
    | "secondSpecialistId"
    | "driverId"
    | "tripType"
    | "customerLocation"
    | "serviceAssignments"
    | "addServiceSourceIds"
  >,
  /** Only the preview updates the list; a send must match what was reviewed. */
  options: { syncWithRekaz?: boolean } = {},
): Promise<DispatchContext> {
  const supabase = await createServerSupabaseClient();
  const { data: saved, error: orderErr } = await supabase
    .from("driver_orders")
    .select(ORDER_COLS)
    .eq("id", id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (orderErr) throw new Error(orderErr.message);
  if (!saved) throw new Error("الطلب غير موجود");

  const order = saved as DriverOrder;
  if (order.status === "sent" || order.dispatch_state === "sent") {
    throw new Error("تم إرسال هذا الطلب بالفعل");
  }
  const dispatchServices = await servicesForDispatchOrder(order).catch(
    () => [] as VisitService[],
  );
  await assertRekazVisitDispatchable(
    getAdminSupabaseClient(),
    order.customer_phone,
    order.arrival_at,
    dispatchServices
      .map((service) => service.sourceId)
      .filter((sourceId): sourceId is string => Boolean(sourceId)),
  );
  const tripType = input.tripType ?? order.trip_type;

  type SpecialistContact = {
    id: string;
    full_name: string;
    phone: string | null;
    nationality?: string | null;
    preferred_language?: string | null;
  };
  if (input.secondSpecialistId && input.secondSpecialistId === input.specialistId) {
    throw new Error("اختاري أخصائيتين مختلفتين");
  }
  const fetchSpecialist = async (id: string, cols: string) => {
    const { data, error } = await supabase
      .from("specialists")
      .select(cols)
      .eq("id", id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle();
    return { data: data as SpecialistContact | null, error };
  };
  const specialistFor = (id: string) => fetchSpecialist(id,
    "id, full_name, phone, nationality, preferred_language"
  ).then(async (result) =>
    missingPreferredLanguage(result.error)
      ? (await fetchSpecialist(id, "id, full_name, phone, nationality")).data
      : missingNationality(result.error)
        ? (await fetchSpecialist(id, "id, full_name, phone")).data
        : result.data
  );
  let services: VisitService[];
  const [specialist, secondSpecialist, { data: driver }, { data: conv }, loadedServices] =
    await Promise.all([
    specialistFor(input.specialistId),
    input.secondSpecialistId ? specialistFor(input.secondSpecialistId) : Promise.resolve(null),
    supabase
      .from("drivers")
      .select("id, full_name, phone")
      .eq("id", input.driverId)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle(),
    supabase
      .from("conversations")
      .select("id, customer_name")
      .eq("id", order.conversation_id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle(),
    Promise.resolve(dispatchServices),
  ]);
  services = loadedServices;

  // Assigning a service needs a row to write the assignee onto. Orders raised
  // before the snapshot existed read their services straight from Rekaz, which
  // carries no row id — so capture them now, once, rather than offering a split
  // that cannot be saved. A customer with no Rekaz booking at all simply has no
  // services to divide.
  if (services.length && !services.some((service) => service.id)) {
    await snapshotRekazVisitServices({
      orderId: order.id,
      customerPhone: order.customer_phone,
      arrivalAt: order.arrival_at,
    }).catch((error) =>
      console.error("Failed to capture visit services before dispatch", error),
    );
    const captured = await servicesForOrder(order).catch(() => [] as VisitService[]);
    if (captured.some((service) => service.id)) services = captured;
  }
  if (!specialist) throw new Error("Specialist not found");
  if (input.secondSpecialistId && !secondSpecialist) throw new Error("Second specialist not found");
  // A phone is the driver's app login, not a delivery address any more, so a
  // roster row without one still dispatches.
  if (!driver) throw new Error("Driver not found");
  if (!conv) throw new Error("Conversation not found");

  let missingServices: MissingService[] = [];
  const notices: string[] = [];
  if (options.syncWithRekaz && !(await extraTeamSourceOrder(order.id))) {
    try {
      const synced = await syncVisitWithRekaz(order, services, input.addServiceSourceIds ?? []);
      services = synced.services;
      missingServices = synced.missing;
      notices.push(...synced.notices);
    } catch (error) {
      console.error("[dispatch] Could not compare the visit with Rekaz", error);
      notices.push("تعذّرت مقارنة الخدمات مع ركاز. راجعيها هناك قبل الإرسال.");
    }
  }
  services = await withRekazProviders(services);

  // One message goes to both specialists, so a split is carried in the text:
  // each service names who performs it.
  const assignments = input.serviceAssignments ?? {};
  const assignedServices = services.map((service) => ({
    ...service,
    assignedSpecialistId:
      (service.id ? assignments[service.id] : null) ?? service.assignedSpecialistId ?? null,
  }));

  return {
    // Orders raised before this fix still carry the booking sheet's hour; the
    // preview and the send both correct it before a message is composed.
    order: await coverVisitServices(order, services),
    tripType,
    services: assignedServices,
    customerLocation: input.customerLocation?.trim() || order.customer_location,
    // Trip cost comes from the order's district (priced in the database when
    // one is chosen). Preserve whatever the order already carries; never
    // replace it with the old one-way/round-trip tariff.
    price: order.price,
    specialist,
    secondSpecialist,
    driver: driver as { id: string; full_name: string; phone: string | null },
    customerName: (conv.customer_name as string | null) ?? null,
    notices,
    missingServices,
  };
}

/**
 * The specialist's message, and what the employee should know about it.
 *
 * For the app's languages the wording and the service names are written down,
 * so the only thing left to a live translation is the employee's own note (or
 * a service too new for the list). If that call fails, only that piece stays
 * in Arabic and the preview says which, instead of the whole service list.
 */
async function composeSpecialistMessage(
  context: DispatchContext,
  note: string | null,
): Promise<{ text: string; language: string; notices: string[] }> {
  const { specialist, secondSpecialist } = context;
  const team = [specialist, ...(secondSpecialist ? [secondSpecialist] : [])].map(
    (member) => ({ id: member.id, name: member.full_name }),
  );
  const { owned, notices } = planServiceOwners(context.services, team);
  const labelled = (names: string[], latin: boolean) =>
    context.services.map((service, index) => {
      const owners = owned[index].owners.map((owner) => (latin ? latinName(owner) : owner));
      return {
        ...service,
        name: owners.length
          ? `${names[index]} — ${owners.join(latin ? " + " : " و")}`
          : names[index],
      };
    });
  const details = {
    specialistName: team.map((member) => member.name).join(" و "),
    arrivalAt: context.order.arrival_at,
    durationMinutes: context.order.duration_minutes,
    tripType: context.tripType,
    note,
    sessionLink: null,
  };
  const arabic = formatSpecialistOrderMessage({
    ...details,
    driverName: context.driver.full_name,
    services: labelled(context.services.map((service) => service.name), false),
  });

  const language = specialistDispatchLanguageOf(
    specialist.nationality,
    specialist.preferred_language,
    specialist.id,
  );
  const target = language.targetLanguage;
  if (!target) return { text: arabic, language: "العربية", notices };

  const code = specialistFallbackCodeOf(
    specialist.nationality,
    specialist.preferred_language,
    specialist.id,
  );
  const written = SPECIALIST_LANGUAGES.find((entry) => entry.code === code);
  const hasWrittenCopy = written?.targetLanguage === target;
  if (!hasWrittenCopy) {
    // A language we hold no wording for (Thai, Hindi…): translate it whole.
    const translated = await translateMessage(arabic, target);
    if (translated) return { text: translated, language: language.label, notices };
    notices.push(`تعذّرت الترجمة إلى ${language.label}، والرسالة الآن بالإنجليزية.`);
  }

  const wordingTarget = written?.targetLanguage ?? "English";
  const untranslated: string[] = [];
  const namesReady = Promise.all(
    context.services.map(async (service) => {
      const known = localServiceName(service.name, code);
      if (known) return known;
      if (!hasArabic(service.name)) return service.name;
      const translated = await translateMessage(service.name, wordingTarget);
      if (!translated) untranslated.push(service.name);
      return translated ?? service.name;
    }),
  );
  const [names, translatedNote] = await Promise.all([
    namesReady,
    note && hasArabic(note) ? translateMessage(note, wordingTarget) : null,
  ]);
  let localNote = note;
  if (note && hasArabic(note)) {
    if (translatedNote) localNote = translatedNote;
    else notices.push("لم تُترجم ملاحظتك وبقيت بالعربية. اكتبيها بلغتها أو أعيدي المحاولة.");
  }
  if (untranslated.length) {
    notices.push(
      `بقيت هذه الخدمات بالعربية لأن ترجمتها تعذّرت: ${[...new Set(untranslated)].join("، ")}. اكتبيها بلغتها قبل الإرسال.`,
    );
  }
  return {
    text: fallbackSpecialistOrderMessage(code, {
      ...details,
      note: localNote,
      driverName: latinName(context.driver.full_name),
      services: labelled(names, true),
    }),
    language: specialistFallbackLabel(code),
    notices,
  };
}

export async function previewBookingDispatch(
  id: string,
  input: DispatchPreviewInput,
): Promise<DispatchPreview> {
  const context = await loadDispatchContext(id, input, { syncWithRekaz: true });
  const orderDetails = {
    specialistName: [context.specialist.full_name, context.secondSpecialist?.full_name]
      .filter(Boolean)
      .join(" و "),
    arrivalAt: context.order.arrival_at,
    durationMinutes: context.order.duration_minutes,
    customerLocation: context.customerLocation,
    customerName: context.customerName,
    customerPhone: context.order.customer_phone,
    tripType: context.tripType,
  };
  const driverMessage =
    input.driverMessage?.trim().slice(0, 3000) ||
    formatDriverOrderMessage(orderDetails);
  const message = await composeSpecialistMessage(
    context,
    input.specialistNote?.trim() || null,
  );
  const late = arrivalNotice(context.order.arrival_at, context.services, (iso) =>
    ARRIVAL_FMT.format(new Date(iso)),
  );

  return {
    driverMessage,
    specialistMessage: message.text,
    // Name the language of the text actually produced, never the one intended.
    specialistLanguage: message.language,
    notices: [...context.notices, ...(late ? [late] : []), ...message.notices],
    missingServices: context.missingServices,
    automaticAdditions: [],
  };
}

/**
 * Deliver one queued WhatsApp copy, exactly once.
 *
 * Claiming before sending is what survives a retry: a second attempt finds the
 * event already taken and reports its stored outcome instead of sending twice.
 */
async function deliverOutboxText(input: {
  commandId: string;
  eventId: string | null;
}): Promise<{ sent: boolean; error: string | null }> {
  if (!input.eventId) return { sent: false, error: null };
  const claimed = await claimOutboxEvent({
    restaurantId: KIARA_RESTAURANT_ID,
    commandId: input.commandId,
    eventId: input.eventId,
  });
  if (!claimed.claimed) {
    return {
      sent: claimed.status === "sent",
      error: claimed.status === "sent" ? null : `OUTBOX_${claimed.status ?? "NOT_CLAIMED"}`,
    };
  }
  if (!isOpenWaConfigured()) {
    return { sent: false, error: "OPENWA_NOT_CONFIGURED" };
  }
  try {
    await ordersNumber.sendText(
      claimed.event.payload.recipient,
      claimed.event.payload.body,
    );
    return { sent: true, error: null };
  } catch (error) {
    return {
      sent: false,
      error: error instanceof Error ? error.message.slice(0, 500) : "OPENWA_SEND_FAILED",
    };
  }
}

/**
 * Attach the assignment to the order, then reach the field team both ways.
 *
 * The command writes the assignment and both notes in one statement, so the
 * moment an order is dispatched it is already complete in the app. Everything
 * after that is a nudge — the push, and the WhatsApp copy of the same note —
 * and none of it can fail the order: a phone with notifications off, a stale
 * token or a disconnected WhatsApp engine must not make an order the field
 * team can already see read as failed. Each nudge reports its own result so a
 * failed WhatsApp copy can be retried on its own.
 */
/**
 * Check who performs what before the visit is sent.
 *
 * Only a second specialist makes this meaningful, and only a screen that
 * actually offers the choice sends it — an older app build sends nothing and
 * dispatches exactly as it always has. When a split IS sent it must be
 * complete: a service nobody owns would appear in neither specialist's work,
 * which is the one outcome the feature must never produce.
 */
function checkedServiceAssignments(input: {
  assignments: ServiceAssignments;
  services: VisitService[];
  specialist: { id: string; full_name: string };
  secondSpecialist: { id: string; full_name: string } | null;
}): [serviceId: string, specialistId: string][] {
  const { specialist, secondSpecialist } = input;
  if (!secondSpecialist || !Object.keys(input.assignments).length) return [];

  const team = [specialist, secondSpecialist];
  const known = new Map(
    input.services.flatMap((service) => (service.id ? [[service.id, service] as const] : [])),
  );
  // A service cancelled in Rekaz since the screen opened is simply gone.
  const entries = Object.entries(input.assignments).filter(([serviceId]) => known.has(serviceId));
  if (entries.some(([, specialistId]) => !team.some((member) => member.id === specialistId))) {
    throw new Error("لا يمكن إسناد خدمة لأخصائية خارج هذه الزيارة");
  }
  if (entries.length < known.size) {
    throw new Error("حددي الأخصائية المسؤولة عن كل خدمة قبل الإرسال");
  }
  // One service both of them perform (a couple's package) stays unassigned, so
  // it shows in both their apps.
  const { owned } = planServiceOwners(
    input.services,
    team.map((member) => ({ id: member.id, name: member.full_name })),
  );
  const shared = new Set(
    input.services.filter((_, index) => owned[index].shared).map((service) => service.id),
  );
  return entries.filter(([serviceId]) => !shared.has(serviceId));
}

/**
 * Save the split on the order's services.
 *
 * Must run after the dispatch command has written both specialists: the
 * database refuses an assignee who is not on the order yet, and saving first
 * is why most splits were silently lost and each specialist's app kept showing
 * the whole visit.
 */
async function saveServiceAssignments(
  orderId: string,
  entries: [serviceId: string, specialistId: string][],
): Promise<void> {
  const admin = getAdminSupabaseClient();
  const results = await Promise.all(
    entries.map(([serviceId, specialistId]) =>
      admin
        .from("order_visit_services")
        .update({ assigned_specialist_id: specialistId })
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .eq("order_id", orderId)
        .eq("id", serviceId),
    ),
  );
  // The messages already name who does what, so a failure here must not stop
  // an order that is on its way.
  for (const { error } of results) {
    if (error) console.error("[dispatch] Could not save a service assignment", error.message);
  }
}

export async function dispatchBooking(
  id: string,
  input: DispatchBookingInput
): Promise<{
  order: DriverOrderRow;
  /** The WhatsApp copy to the driver. The order is assigned either way. */
  sent: boolean;
  specialistSent: boolean | null;
  secondSpecialistSent: boolean | null;
  /** Did at least one device accept the push? Reported, never fatal. */
  notified: boolean;
}> {
  const context = await loadDispatchContext(id, input);
  const specialistMessage = input.specialistMessage.trim();

  const assignments = checkedServiceAssignments({
    assignments: input.serviceAssignments ?? {},
    services: context.services,
    specialist: context.specialist,
    secondSpecialist: context.secondSpecialist,
  });

  // Uploaded before the command so the notes and their attachments commit
  // together; a failed upload costs the attachment, not the dispatch.
  const upload = async (file?: DispatchBookingInput["specialistVoice"]) =>
    file
      ? (
          await uploadBase64Media({
            restaurantId: KIARA_RESTAURANT_ID,
            conversationId: context.order.conversation_id,
            contentType: file.contentType,
            base64: file.base64,
            originalFilename: file.filename ?? null,
          })
        ).storage_path
      : null;
  const [specialistVoicePath, doorPhotoPath] = await Promise.all([
    upload(input.specialistVoice),
    upload(input.doorPhoto),
  ]);

  const prepared = await prepareOrderDispatchCommand({
    restaurantId: KIARA_RESTAURANT_ID,
    orderId: id,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
    actor: input.actor,
    specialistId: input.specialistId,
    secondSpecialistId: input.secondSpecialistId ?? null,
    driverId: input.driverId,
    tripType: context.tripType,
    price: context.price,
    districtId: input.districtId ?? null,
    customerLocation: context.customerLocation,
    driverNote: input.driverMessage.trim(),
    specialistNote: specialistMessage,
    specialistVoicePath,
    driverPhone: context.driver.phone,
    specialistPhone: context.specialist.phone,
    secondSpecialistPhone: context.secondSpecialist?.phone ?? null,
    doorPhotoPath,
  });
  const commandId = String(prepared.commandId);
  const driverOutboxId =
    typeof prepared.driverOutboxId === "string" ? prepared.driverOutboxId : null;
  const specialistOutboxId =
    typeof prepared.specialistOutboxId === "string"
      ? prepared.specialistOutboxId
      : null;
  const secondSpecialistOutboxId =
    typeof prepared.secondSpecialistOutboxId === "string"
      ? prepared.secondSpecialistOutboxId
      : null;

  await Promise.all([
    ensureFieldOrderProgress(id).catch(() => undefined),
    saveServiceAssignments(id, assignments).catch((error) =>
      console.error("[dispatch] Could not save the service split", error),
    ),
  ]);

  const [push, driverDelivery, specialistDelivery, secondSpecialistDelivery] = await Promise.all([
    notifyFieldOrderAssigned({
      orderId: id,
      customerName: context.customerName,
      specialistIds: [input.specialistId, input.secondSpecialistId].filter(
        (value): value is string => Boolean(value),
      ),
      driverId: input.driverId,
    }).catch(() => null),
    deliverOutboxText({ commandId, eventId: driverOutboxId }),
    deliverOutboxText({ commandId, eventId: specialistOutboxId }),
    deliverOutboxText({ commandId, eventId: secondSpecialistOutboxId }),
  ]);

  // Attachments follow their written copy on WhatsApp, and are stored on the
  // order either way — so each of them still has it in the app when WhatsApp
  // is down.
  if (specialistDelivery.sent && input.specialistVoice && context.specialist.phone) {
    await ordersNumber
      .sendMedia(context.specialist.phone, {
        base64: input.specialistVoice.base64,
        contentType: input.specialistVoice.contentType,
        filename: input.specialistVoice.filename ?? undefined,
        ptt: true,
      })
      .catch(() => undefined);
  }
  if (
    secondSpecialistDelivery.sent &&
    input.specialistVoice &&
    context.secondSpecialist?.phone
  ) {
    await ordersNumber
      .sendMedia(context.secondSpecialist.phone, {
        base64: input.specialistVoice.base64,
        contentType: input.specialistVoice.contentType,
        filename: input.specialistVoice.filename ?? undefined,
        ptt: true,
      })
      .catch(() => undefined);
  }
  if (driverDelivery.sent && input.doorPhoto && context.driver.phone) {
    await ordersNumber
      .sendMedia(context.driver.phone, {
        base64: input.doorPhoto.base64,
        contentType: input.doorPhoto.contentType,
        filename: input.doorPhoto.filename ?? undefined,
        caption: "باب العميلة",
      })
      .catch(() => undefined);
  }

  const finished = await finishOrderDispatchCommand({
    restaurantId: KIARA_RESTAURANT_ID,
    orderId: id,
    commandId,
    driverSent: driverDelivery.sent,
    specialistSent: specialistDelivery.sent,
    secondSpecialistSent: secondSpecialistDelivery.sent,
    driverError: driverDelivery.error,
    specialistError: specialistDelivery.error,
    secondSpecialistError: secondSpecialistDelivery.error,
  });
  const raw = finished.order;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("تعذّر قراءة الطلب بعد الإرسال");
  }
  const [enriched] = await withNames(await createServerSupabaseClient(), [
    raw as unknown as DriverOrder,
  ]);
  return {
    order: enriched,
    sent: driverDelivery.sent,
    specialistSent: specialistOutboxId ? specialistDelivery.sent : null,
    secondSpecialistSent: secondSpecialistOutboxId
      ? secondSpecialistDelivery.sent
      : null,
    notified: Boolean(push && push.accepted > 0),
  };
}

/** Drop the bot-collected booking_request flag from a conversation, if any. */
export async function clearBookingRequest(conversationId: string): Promise<void> {
  const admin = getAdminSupabaseClient();
  const { data: conv, error: readError } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  const metadata = (conv?.metadata as Record<string, unknown> | null) ?? null;
  if (!metadata || !("booking_request" in metadata)) return;
  const rest = { ...metadata };
  delete rest.booking_request;
  const { error } = await admin
    .from("conversations")
    .update({ metadata: rest })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) throw new Error(error.message);
}

/** Recent orders for a conversation. */
export async function listOrdersForConversation(
  conversationId: string
): Promise<DriverOrder[]> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("driver_orders")
    .select(ORDER_COLS)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as DriverOrder[];
}

/**
 * Run a `driver_orders` read down the column ladder, then resolve names.
 *
 * The ladder is the deploy-ahead-of-migration guard described at ORDER_COLS;
 * every read needs it, so it lives here once rather than being copied into
 * each caller.
 */
async function readOrders(
  supabase: AuthedClient,
  build: (cols: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<DriverOrderRow[]> {
  let { data, error } = await build(ORDER_COLS_WITH_DISTRICT);
  if (error && missingSecondReturnDriver(error)) {
    ({ data, error } = await build(ORDER_COLS_WITH_DISTRICT_BEFORE_SECOND_RETURN));
  }
  if (error && missingDistrict(error)) {
    ({ data, error } = await build(ORDER_COLS_WITH_RETURN_DRIVER));
  }
  if (error && missingReturnDriver(error)) {
    ({ data, error } = await build(ORDER_COLS_WITH_SECOND_SPECIALIST));
  }
  if (error && missingSecondSpecialist(error)) {
    ({ data, error } = await build(ORDER_COLS_WITH_DOOR));
  }
  if (error && missingDoorPhoto(error)) {
    ({ data, error } = await build(ORDER_COLS_WITH_NOTES));
  }
  if (error && missingDispatchNotes(error)) {
    ({ data, error } = await build(ORDER_COLS_WITH_REKAZ));
  }
  if (error && missingRekazLink(error)) {
    ({ data, error } = await build(ORDER_COLS_WITH_EDITOR));
  }
  if (error && missingUpdatedBy(error)) ({ data, error } = await build(ORDER_COLS));
  if (error && missingOperationalColumns(error)) {
    ({ data, error } = await build(ORDER_COLS_LEGACY));
    if (error) throw new Error(error.message);
    return withNames(
      supabase,
      withLegacyOperationalDefaults((data ?? []) as DriverOrder[]),
    );
  }
  if (error) throw new Error(error.message);
  return withNames(supabase, (data ?? []) as DriverOrder[]);
}

export interface DriverOrderQuery {
  limit?: number;
  /** Inclusive arrival window. The calendar asks for a week, not for "the
   * newest 200 rows, most of which it will discard". */
  from?: string;
  to?: string;
}

/** Newest-arrival-first orders for the /orders view, with names resolved. */
export async function listDriverOrders(
  options: number | DriverOrderQuery = 200,
): Promise<DriverOrderRow[]> {
  const { limit = 200, from, to } =
    typeof options === "number" ? { limit: options } : options;
  const supabase = await createServerSupabaseClient();
  return readOrders(supabase, (cols) => {
    let query = supabase
      .from("driver_orders")
      .select(cols)
      .eq("restaurant_id", KIARA_RESTAURANT_ID);
    if (from) query = query.gte("arrival_at", from);
    if (to) query = query.lte("arrival_at", to);
    return query.order("arrival_at", { ascending: false }).limit(limit);
  });
}

/**
 * One enriched order.
 *
 * Worth its own read: resolving a single order by scanning the newest
 * thousand and enriching every one of them cost five queries and grew with
 * the salon's history, on the path that opens the dispatch modal.
 */
export async function getDriverOrderById(
  id: string,
): Promise<DriverOrderRow | null> {
  const supabase = await createServerSupabaseClient();
  const [row] = await readOrders(supabase, (cols) =>
    supabase
      .from("driver_orders")
      .select(cols)
      .eq("id", id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .limit(1),
  );
  return row ?? null;
}

export interface OrderPatch {
  arrivalAt?: string;
  customerLocation?: string;
  durationMinutes?: number;
  tripType?: TripType;
  specialistId?: string | null;
  /**
   * A colleague joining the same visit — same car, same trip — or null to take
   * her off it. Before this, the only way to add one after the order was sent
   * was «فريق إضافي», a second order that counted a trip the driver never made.
   */
  secondSpecialistId?: string | null;
  driverId?: string | null;
  returnDriverId?: string | null;
  secondReturnDriverId?: string | null;
  /** Owner/manager-only — the routes gate this before calling. */
  price?: number | null;
  returnPrice?: number | null;
  secondReturnPrice?: number | null;
  /** Storage path set only by the authenticated door-photo upload route. */
  doorPhotoPath?: string | null;
  /**
   * Any employee. The trip cost follows from it in the database; null clears
   * both, leaving the order with no cost until a district is chosen again.
   */
  districtId?: string | null;
}

/**
 * Edit a saved order. Everything the booking sheet collects stays editable
 * afterwards: plans move, a customer sends a better pin, a driver swaps out.
 *
 * Editing never re-sends — an order already on a driver's WhatsApp keeps its
 * `sent` status and the page offers "إعادة الإرسال" so the change reaches them
 * deliberately rather than as a side effect of typing.
 */
export async function updateDriverOrder(
  id: string,
  patch: OrderPatch,
  command: {
    expectedVersion: number;
    idempotencyKey: string;
    actor: OperationsActor;
  },
  options: {
    /**
     * The WhatsApp copy for a specialist this edit adds, exactly as the
     * employee confirmed it in the edit sheet. Blank sends none: she still
     * gets the push and the order in her app.
     */
    addedSpecialistMessage?: string | null;
  } = {},
): Promise<DriverOrderRow> {
  const supabase = await createServerSupabaseClient();
  // Read before the edit so a newly added specialist is told she is on the
  // visit, rather than told it "changed" as if she had been on it all along.
  let previousSecondSpecialistId: string | null = null;
  if (patch.secondSpecialistId !== undefined) {
    const { data: before } = await getAdminSupabaseClient()
      .from("driver_orders")
      .select("second_specialist_id")
      .eq("id", id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle();
    previousSecondSpecialistId =
      (before?.second_specialist_id as string | null | undefined) ?? null;
  }
  const result = await updateOrderCommand({
    restaurantId: KIARA_RESTAURANT_ID,
    orderId: id,
    expectedVersion: command.expectedVersion,
    idempotencyKey: command.idempotencyKey,
    actor: command.actor,
    patch: { ...patch },
  });
  const data = result.order;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("تعذّر قراءة الطلب بعد التحديث");
  }

  const [row] = await withNames(supabase, [data as unknown as DriverOrder]);

  // A trip-cost correction is private bookkeeping. It must remain audited,
  // but it is not an operational change and should not notify the field team.
  // Choosing the district is the same thing: it prices the trip and changes
  // nothing the driver or specialist does.
  if (
    Object.keys(patch).every(
      (key) =>
        key === "price" ||
        key === "returnPrice" ||
        key === "secondReturnPrice" ||
        key === "districtId",
    )
  ) {
    return row;
  }

  // Once the specialist has finished the visit, an edit is a correction to
  // the record (staff fixing the time to what happened, for the reports). It
  // stays audited but tells nobody: the driver had been getting "تحديث في
  // الطلب" for work done the day before — 22 times in three weeks by
  // 2026-11-05 — and once for an old order moved to a new date by mistake.
  const progress = (await fieldProgressFor([id])).get(id);
  if (progress?.completedAt || progress?.completionOutcome) {
    return row;
  }

  const customerName = row.customer_name;
  const specialistId = row.specialist_id;
  const driverId = row.driver_id;
  const returnDriverId = row.return_driver_id ?? null;
  const secondReturnDriverId = row.second_return_driver_id ?? null;
  // Only a sent order has anyone to tell: before dispatch the colleague is
  // simply preselected, and the dispatch preview sends her the order itself.
  const alreadySent = row.status === "sent" || row.dispatch_state === "sent";
  const addedSpecialistId =
    alreadySent &&
    patch.secondSpecialistId &&
    patch.secondSpecialistId !== previousSecondSpecialistId &&
    row.second_specialist_id === patch.secondSpecialistId
      ? patch.secondSpecialistId
      : null;

  // She is told the order is hers — push, plus the copy the employee confirmed
  // — and is left out of the "updated" notice below. Her driver is not told
  // of a new trip: she rides in the car already going.
  if (addedSpecialistId) {
    notifyFieldOrderAssigned({
      orderId: id,
      customerName,
      specialistIds: [addedSpecialistId],
      driverId: null,
    }).catch(() => null);
    const message = options.addedSpecialistMessage?.trim().slice(0, 3000) ?? "";
    if (message.length >= 2 && isOpenWaConfigured()) {
      void (async () => {
        try {
          const { data: added } = await getAdminSupabaseClient()
            .from("specialists")
            .select("phone")
            .eq("id", addedSpecialistId)
            .eq("restaurant_id", KIARA_RESTAURANT_ID)
            .maybeSingle();
          if (added?.phone) await ordersNumber.sendText(added.phone, message);
        } catch {
          // WhatsApp errors are non-fatal; the push and the app carry it.
        }
      })();
    }
  }

  // The specialist is told in her own language on both channels; the driver
  // copy stays Arabic. Her row is read once here so the push (fired now) and
  // the WhatsApp copy (below) share the same resolved language and phone.
  let specialistPhone: string | null = null;
  let specialistCopy: SpecialistFieldCopy | null = null;
  if (specialistId) {
    const { data: sp } = await getAdminSupabaseClient()
      .from("specialists")
      .select("phone, nationality, preferred_language")
      .eq("id", specialistId)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle();
    if (sp) {
      specialistPhone = (sp.phone as string | null) ?? null;
      specialistCopy = specialistOrderUpdatedCopy({
        specialistId,
        nationality: sp.nationality as string | null,
        preferredLanguage: sp.preferred_language as string | null,
        customerName,
        arrivalAt: row.arrival_at,
      });
    }
  }

  notifyFieldOrderUpdated({
    orderId: id,
    customerName,
    specialistId,
    secondSpecialistId: addedSpecialistId ? null : row.second_specialist_id,
    driverId,
    returnDriverId,
    secondReturnDriverId,
    specialistCopy: specialistCopy
      ? { title: specialistCopy.pushTitle, body: specialistCopy.pushBody }
      : undefined,
  }).catch(() => null);

  if (isOpenWaConfigured()) {
    const admin = getAdminSupabaseClient();
    const nameStr = customerName ? `العميلة ${customerName}` : "العميلة";
    const arrival = ARRIVAL_FMT.format(new Date(row.arrival_at));
    const location = row.customer_location;

    void (async () => {
      try {
        if (driverId) {
          const res = await admin
            .from("drivers")
            .select("phone")
            .eq("id", driverId)
            .eq("restaurant_id", KIARA_RESTAURANT_ID)
            .maybeSingle();
          if (res.data?.phone) {
            await ordersNumber.sendText(
              res.data.phone,
              `🚗 *تحديث في الطلب*\n\nتم تعديل تفاصيل الطلب لـ ${nameStr}.\n🕒 موعد الوصول: ${arrival}\n📍 الموقع: ${location}`,
            );
          }
        }

        if (returnDriverId && returnDriverId !== driverId) {
          const res = await admin
            .from("drivers")
            .select("phone")
            .eq("id", returnDriverId)
            .eq("restaurant_id", KIARA_RESTAURANT_ID)
            .maybeSingle();
          if (res.data?.phone) {
            await ordersNumber.sendText(
              res.data.phone,
              `🚗 *رحلة عودة جديدة*\n\nستعيد الأخصائية من منزل ${nameStr} بعد انتهاء الخدمة.\n🕒 موعد الزيارة: ${arrival}\n📍 الموقع: ${location}`,
            );
          }
        }

        if (
          secondReturnDriverId &&
          secondReturnDriverId !== driverId &&
          secondReturnDriverId !== returnDriverId
        ) {
          const res = await admin
            .from("drivers")
            .select("phone")
            .eq("id", secondReturnDriverId)
            .eq("restaurant_id", KIARA_RESTAURANT_ID)
            .maybeSingle();
          if (res.data?.phone) {
            await ordersNumber.sendText(
              res.data.phone,
              `🚗 *رحلة عودة جديدة*\n\nستعيد الأخصائية الثانية من منزل ${nameStr} بعد انتهاء الخدمة.\n🕒 موعد الزيارة: ${arrival}\n📍 الموقع: ${location}`,
            );
          }
        }

        if (specialistPhone && specialistCopy) {
          await ordersNumber.sendText(specialistPhone, specialistCopy.whatsappBody);
        }
      } catch {
        // WhatsApp errors are non-fatal
      }
    })();
  }

  return row;
}

/**
 * The edit command names a bad specialist pairing by code; staff read it as
 * Arabic. Null when the error is something else.
 */
export function specialistTeamErrorMessage(error: unknown): string | null {
  const code = error instanceof Error ? error.message : "";
  switch (code) {
    case "SPECIALISTS_MUST_DIFFER":
      return "اختاري أخصائيتين مختلفتين";
    case "SECOND_SPECIALIST_NEEDS_PRIMARY":
      return "حددي الأخصائية الأولى قبل إضافة أخصائية ثانية";
    case "SECOND_SPECIALIST_NOT_AVAILABLE":
      return "الأخصائية الثانية غير متاحة";
    case "ORDER_PATCH_INVALID":
      // A database still without this change refuses the new field.
      return "إضافة أخصائية ثانية غير متاحة بعد، حدّثي لاحقًا";
    default:
      return null;
  }
}

export async function cancelDriverOrder(
  id: string,
  command: {
    actor: OperationsActor;
  },
): Promise<DriverOrderRow> {
  const admin = getAdminSupabaseClient();
  const supabase = await createServerSupabaseClient();

  const { data: order, error } = await admin
    .from("driver_orders")
    .select(ORDER_COLS_WITH_RETURN_DRIVER)
    .eq("id", id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();

  if (error || !order) throw new Error("الطلب غير موجود");

  const { data: updated, error: updateError } = await admin
    .from("driver_orders")
    .update({
      status: "cancelled",
      dispatch_state: "cancelled",
      updated_at: new Date().toISOString(),
      updated_by: command.actor.teamMemberId,
      version: (Number(order.version) || 1) + 1,
    })
    .eq("id", id)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .select("*")
    .single();

  if (updateError || !updated) {
    throw new Error(updateError?.message || "تعذّر إلغاء الطلب");
  }

  // `actor_type` is required. Without it every cancel event was refused, and
  // since the error came back as a value rather than a throw, nothing showed:
  // no cancellation reached the audit trail before 2026-10-26.
  const { error: eventError } = await admin.from("operation_events").insert({
    restaurant_id: KIARA_RESTAURANT_ID,
    aggregate_type: "driver_order",
    aggregate_id: id,
    event_type: "driver_order.cancelled",
    actor_type: command.actor.teamMemberId ? "team_member" : "owner",
    actor_user_id: command.actor.userId,
    actor_team_member_id: command.actor.teamMemberId,
    actor_role: command.actor.role,
    payload: { cancelled_at: new Date().toISOString() },
  });
  if (eventError) {
    // The cancel stands either way; only the audit row is missing.
    console.error("Failed to record order cancellation", eventError);
  }

  const [row] = await withNames(supabase, [updated as unknown as DriverOrder]);

  const customerName = row.customer_name;
  const specialistId = row.specialist_id;
  const driverId = row.driver_id;

  // Localise the specialist's cancellation to her language on both channels;
  // the driver copy stays Arabic. Read her row once and share it.
  let specialistPhone: string | null = null;
  let specialistCopy: SpecialistFieldCopy | null = null;
  if (specialistId) {
    const { data: sp } = await admin
      .from("specialists")
      .select("phone, nationality, preferred_language")
      .eq("id", specialistId)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle();
    if (sp) {
      specialistPhone = (sp.phone as string | null) ?? null;
      specialistCopy = specialistOrderCancelledCopy({
        specialistId,
        nationality: sp.nationality as string | null,
        preferredLanguage: sp.preferred_language as string | null,
        customerName,
      });
    }
  }

  notifyFieldOrderCancelled({
    orderId: id,
    customerName,
    specialistId,
    secondSpecialistId: row.second_specialist_id,
    driverId,
    returnDriverId: row.return_driver_id,
    secondReturnDriverId: row.second_return_driver_id,
    specialistCopy: specialistCopy
      ? { title: specialistCopy.pushTitle, body: specialistCopy.pushBody }
      : undefined,
  }).catch(() => null);

  if (isOpenWaConfigured()) {
    const nameStr = customerName ? `العميلة ${customerName}` : "العميلة";
    void (async () => {
      try {
        if (driverId) {
          const res = await admin
            .from("drivers")
            .select("phone")
            .eq("id", driverId)
            .eq("restaurant_id", KIARA_RESTAURANT_ID)
            .maybeSingle();
          if (res.data?.phone) {
            await ordersNumber.sendText(
              res.data.phone,
              `❌ *إلغاء رحلة*\n\nتم إلغاء الرحلة المخصصة لك لـ ${nameStr}.`,
            );
          }
        }

        if (specialistPhone && specialistCopy) {
          await ordersNumber.sendText(specialistPhone, specialistCopy.whatsappBody);
        }
      } catch {
        // WhatsApp errors are non-fatal
      }
    })();
  }

  return row;
}

/**
 * Reach the field team again about an order they already have — the recovery
 * path for a WhatsApp copy that failed, or a phone that never showed the
 * notification (app closed on install, token refreshed, notifications off).
 *
 * The WhatsApp copy is re-sent from the note stored on the order, so a resend
 * always mirrors what the app shows rather than rebuilding wording that might
 * drift from it. The row's status and sent_at stay as the dispatch left them:
 * the order was assigned then, and a repeat nudge does not change that.
 */
export async function resendDriverOrder(
  id: string
): Promise<{ order: DriverOrderRow; sent: boolean }> {
  const supabase = await createServerSupabaseClient();

  const [row] = await readOrders(supabase, (cols) =>
    supabase
      .from("driver_orders")
      .select(cols)
      .eq("id", id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .limit(1),
  );
  if (!row) throw new Error("الطلب غير موجود");
  if (!row.driver_id) throw new Error("لا يوجد سائق مرتبط بهذا الطلب");
  if (!row.specialist_id) throw new Error("لا توجد أخصائية مرتبطة بهذا الطلب");

  const [{ data: driver }, push] = await Promise.all([
    (await createServerSupabaseClient())
      .from("drivers")
      .select("id, phone")
      .eq("id", row.driver_id)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle(),
    notifyFieldOrderAssigned({
      orderId: row.id,
      customerName: row.customer_name ?? null,
      specialistIds: [row.specialist_id, row.second_specialist_id].filter(
        (value): value is string => Boolean(value),
      ),
      driverId: row.driver_id,
      repeat: true,
    }).catch(() => null),
  ]);

  const note = row.driver_note?.trim();
  const phone = driver?.phone as string | null | undefined;
  let whatsappSent = false;
  if (note && phone && isOpenWaConfigured()) {
    whatsappSent = await ordersNumber
      .sendText(phone, note)
      .then(() => true)
      .catch(() => false);
  }

  // Either channel landing counts: the point of the button is that he now
  // knows, not which pipe carried it.
  return {
    order: row,
    sent: whatsappSent || Boolean(push && push.accepted > 0),
  };
}

/**
 * A second team for a visit the first team is already on — a customer booked
 * for two, or a package one specialist cannot finish alone.
 *
 * The visit stays one visit; the extra team is its own operational order with
 * its own specialist, driver and trip, because that is how it is worked: a
 * separate car, separate notes, separate completion. The new row copies the
 * visit (time, address, length, trip type, door photo) and starts pending, so
 * the employee dispatches it through the ordinary preview.
 *
 * It is deliberately left without a Rekaz link. The link is unique per
 * reservation — it is what stops two employees raising the same visit twice by
 * accident — and the specialist's service list is still found from the
 * customer's phone and day.
 */
export async function createExtraTeamOrder(
  sourceOrderId: string,
  actor: OperationsActor,
): Promise<DriverOrderRow> {
  const admin = getAdminSupabaseClient();
  const { data: source, error } = await admin
    .from("driver_orders")
    .select(ORDER_COLS_WITH_DOOR)
    .eq("id", sourceOrderId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!source) throw new Error("الطلب غير موجود");
  const order = source as unknown as DriverOrder;
  if (order.status === "cancelled" || String(order.dispatch_state) === "cancelled") {
    throw new Error("لا يمكن إضافة فريق لطلب ملغي");
  }

  const { data: created, error: insErr } = await admin
    .from("driver_orders")
    .insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      conversation_id: order.conversation_id,
      specialist_id: null,
      driver_id: null,
      arrival_at: order.arrival_at,
      customer_location: order.customer_location,
      customer_phone: order.customer_phone,
      duration_minutes: order.duration_minutes,
      trip_type: order.trip_type,
      price: null,
      status: "pending",
      created_by: actor.userId,
      door_photo_path: order.door_photo_path ?? null,
    })
    .select(ORDER_COLS)
    .single();
  if (insErr) throw new Error(insErr.message);

  try {
    await admin.from("operation_events").insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      aggregate_type: "driver_order",
      aggregate_id: created.id,
      event_type: "driver_order.extra_team_created",
      actor_type: actor.teamMemberId ? "team_member" : "owner",
      actor_user_id: actor.userId,
      actor_team_member_id: actor.teamMemberId,
      actor_role: actor.role,
      payload: { source_order_id: sourceOrderId },
    });
  } catch {
    // The order exists either way; the trail is best-effort as on cancel.
  }

  const [row] = await withNames(await createServerSupabaseClient(), [
    created as unknown as DriverOrder,
  ]);
  return row;
}

/** Batch-resolve specialist/driver/customer/editor names for a page of orders. */
async function withNames(
  supabase: AuthedClient,
  orders: DriverOrder[]
): Promise<DriverOrderRow[]> {
  if (!orders.length) return [];
  const uniq = (values: (string | null | undefined)[]) => [
    ...new Set(values.filter((v): v is string => Boolean(v))),
  ];

  const specialistIds = uniq(
    orders.flatMap((order) => [order.specialist_id, order.second_specialist_id]),
  );
  const [specialists, drivers, customers, editors, progress, services, districts] = await Promise.all([
    rosterNames(supabase, "specialists", specialistIds),
    rosterNames(
      supabase,
      "drivers",
      uniq(orders.flatMap((o) => [
        o.driver_id,
        o.return_driver_id,
        o.second_return_driver_id,
      ])),
    ),
    customerDetails(supabase, uniq(orders.map((o) => o.conversation_id))),
    teamMemberNames(supabase, uniq(orders.map((o) => o.updated_by))),
    fieldProgressFor(orders.map((o) => o.id)),
    getAdminSupabaseClient().from("order_visit_services")
      .select("id, order_id, source_id, name, minutes, starts_at, assigned_specialist_id")
      .eq("restaurant_id", KIARA_RESTAURANT_ID).in("order_id", orders.map(o => o.id)).order("starts_at"),
    districtNames(uniq(orders.map((o) => o.district_id))),
  ]);

  // The detail endpoint enriches one order. Production had the snapshot table
  // but no captured rows, so make the detail self-healing from Rekaz instead
  // of rendering an empty "services" section. Large list reads keep using the
  // single batch query above and avoid one Rekaz request per card.
  let detailServiceFallback: VisitService[] = [];
  if (orders.length === 1 && !services.error && !(services.data ?? []).length) {
    detailServiceFallback = await servicesForDispatchOrder(orders[0]).catch(() => []);
  }

  // A visit that gains a service after the order was raised — the customer
  // adds a wax to her massage — used to keep the duration it was booked with:
  // the detail screen listed three services adding up to an hour and 45 while
  // "مدة الجلسة" still read "ساعة و30 د", and the driver was planned around
  // the short number. Booking and dispatch already stretch a not-yet-sent
  // order to cover its services; the detail read now does the same, so the
  // correction happens when staff open the order rather than only when they
  // reach the dispatch preview. Only ever lengthens, and never touches an
  // order already on its way — same rules as the other two call sites.
  const stretched = new Map<string, number>();
  if (orders.length === 1) {
    const visit = detailServiceFallback.length
      ? detailServiceFallback
      : (services.data ?? [])
          .filter((s) => s.order_id === orders[0].id)
          .map((s) => ({
            id: s.id as string,
            sourceId: s.source_id,
            name: s.name,
            startsAt: s.starts_at as string,
            minutes: s.minutes,
            assignedSpecialistId:
              (s.assigned_specialist_id as string | null) ?? null,
          }));
    const covered = await coverVisitServices(orders[0], visit);
    if (covered.duration_minutes !== orders[0].duration_minutes) {
      stretched.set(orders[0].id, covered.duration_minutes);
    }
  }

  return orders.map((order) => {
    const o = stretched.has(order.id)
      ? { ...order, duration_minutes: stretched.get(order.id)! }
      : order;
    const driver = o.driver_id ? drivers.get(o.driver_id) : undefined;
    const returnDriver = o.return_driver_id
      ? drivers.get(o.return_driver_id)
      : undefined;
    const secondReturnDriver = o.second_return_driver_id
      ? drivers.get(o.second_return_driver_id)
      : undefined;
    const customer = customers.get(o.conversation_id);
    return {
      ...o,
      specialist_name: (o.specialist_id && specialists.get(o.specialist_id)?.fullName) || null,
      second_specialist_name:
        (o.second_specialist_id && specialists.get(o.second_specialist_id)?.fullName) || null,
      driver_name: driver?.fullName ?? null,
      driver_phone: driver?.phone ?? null,
      return_driver_name: returnDriver?.fullName ?? null,
      return_driver_phone: returnDriver?.phone ?? null,
      second_return_driver_name: secondReturnDriver?.fullName ?? null,
      second_return_driver_phone: secondReturnDriver?.phone ?? null,
      district_name: (o.district_id && districts.get(o.district_id)) || null,
      customer_name: customer?.name ?? null,
      updated_by_name: (o.updated_by && editors.get(o.updated_by)) || null,
      specialist_session: fieldSessionStateOf(
        customer?.metadata ?? null,
        o.id,
        "specialist"
      ),
      driver_session: fieldSessionStateOf(
        customer?.metadata ?? null,
        o.id,
        "driver"
      ),
      field_progress: progress.get(o.id) ?? null,
      expected_end_at: new Date(Date.parse(progress.get(o.id)?.serviceStartedAt ?? o.arrival_at) + o.duration_minutes * 60_000).toISOString(),
      approved_services: services.error
        ? undefined
        : ((services.data ?? []).filter((s) => s.order_id === o.id).length
            ? (services.data ?? [])
                .filter((s) => s.order_id === o.id)
                .map((s) => ({
                  id: s.id as string,
                  sourceId: s.source_id,
                  name: s.name,
                  minutes: s.minutes,
                  assignedSpecialistId:
                    (s.assigned_specialist_id as string | null) ?? null,
                }))
            : detailServiceFallback.map((s) => ({
                id: s.id ?? null,
                sourceId: s.sourceId ?? null,
                name: s.name,
                minutes: s.minutes,
                assignedSpecialistId: s.assignedSpecialistId ?? null,
              }))),
    };
  });
}

/**
 * The in-app step machine for a page of orders.
 *
 * Read with the admin client on purpose: `field_order_progress` is revoked
 * from `authenticated` — only the field app's service-role routes write it —
 * so the RLS client used for the rest of the enrichment would come back empty
 * rather than forbidden, which is the worse failure. The rows are operational
 * timestamps, no different in sensitivity from the schedule itself, and the
 * orders list is already visible to every employee.
 *
 * A failure here never fails the read: an order with no progress row (never
 * dispatched) and an unreadable table both render as "not started".
 */
async function fieldProgressFor(
  orderIds: string[]
): Promise<Map<string, FieldOrderProgressState>> {
  const out = new Map<string, FieldOrderProgressState>();
  if (!orderIds.length) return out;
  // getAdminSupabaseClient() throws outright when the service key is absent,
  // and the query throws on a table an older database does not have yet.
  // Either would take the whole orders screen down over a decoration.
  let data: Record<string, unknown>[] | null = null;
  try {
    const result = await getAdminSupabaseClient()
      .from("field_order_progress")
      .select("*")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .in("order_id", orderIds);
    if (result.error) return out;
    data = result.data as Record<string, unknown>[] | null;
  } catch {
    return out;
  }
  if (!data) return out;
  for (const row of data) {
    out.set(row.order_id as string, {
      driverConfirmedAt: (row.driver_confirmed_at as string | null) ?? null,
      driverArrivedAt: (row.driver_arrived_at as string | null) ?? null,
      specialistPickupAt: (row.specialist_pickup_at as string | null) ?? null,
      driverClientArrivedAt:
        (row.driver_client_arrived_at as string | null) ?? null,
      serviceStartedAt: (row.service_started_at as string | null) ?? null,
      completedAt: (row.completed_at as string | null) ?? null,
      completionOutcome:
        row.completion_outcome === "not_done"
          ? "not_done"
          : row.completion_outcome === "done" || row.completed_at
            ? "done"
            : null,
      completionNote: (row.completion_note as string | null) ?? null,
      driverReturnedAt: (row.driver_returned_at as string | null) ?? null,
      specialistReturnPickupAt:
        (row.specialist_return_pickup_at as string | null) ?? null,
      secondSpecialistReturnPickupAt:
        (row.second_specialist_return_pickup_at as string | null) ?? null,
      driverReturnArrivedAt:
        (row.driver_return_arrived_at as string | null) ?? null,
      secondDriverReturnArrivedAt:
        (row.second_driver_return_arrived_at as string | null) ?? null,
      lastActivityAt:
        (row.last_activity_at as string | null) ?? new Date().toISOString(),
      lastReminderAt: (row.last_reminder_at as string | null) ?? null,
      version: Number(row.version ?? 1),
    });
  }
  return out;
}

/** Team-member display names, for "عُدّل بواسطة …". */
async function teamMemberNames(
  supabase: AuthedClient,
  ids: string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const { data } = await supabase
    .from("team_members")
    .select("id, full_name")
    .in("id", ids);
  for (const row of data ?? []) {
    if (row.full_name) out.set(row.id as string, row.full_name as string);
  }
  return out;
}

async function rosterNames(
  supabase: AuthedClient,
  table: "specialists" | "drivers",
  ids: string[]
): Promise<Map<string, { fullName: string; phone: string | null }>> {
  if (!ids.length) return new Map();
  const { data } = await supabase
    .from(table)
    .select("id, full_name, phone")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .in("id", ids);
  return new Map(
    (data ?? []).map((r) => [
      r.id as string,
      { fullName: r.full_name as string, phone: (r.phone as string | null) ?? null },
    ])
  );
}

async function customerDetails(
  supabase: AuthedClient,
  ids: string[]
): Promise<
  Map<string, { name: string | null; metadata: Record<string, unknown> | null }>
> {
  if (!ids.length) return new Map();
  const { data } = await supabase
    .from("conversations")
    .select("id, customer_name, metadata")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .in("id", ids);
  return new Map(
    (data ?? []).map((r) => [
      r.id as string,
      {
        name: (r.customer_name as string | null) ?? null,
        metadata: (r.metadata as Record<string, unknown> | null) ?? null,
      },
    ])
  );
}

// --------------------------------------------------------------- formatting

const TZ = "Asia/Riyadh"; // Kiara operates in KSA; format arrival stably here.

const ARRIVAL_FMT = new Intl.DateTimeFormat("ar-SA-u-ca-gregory", {
  weekday: "long",
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: TZ,
});

/**
 * The driver's copy: who he is carrying, when, and where to.
 *
 * He is given no service list. His job is the journey — the address, the
 * time, and how long she will be inside so he knows when to come back — and
 * the customer's number, so he can call her at the gate himself instead of the
 * team forwarding it by hand on every order (asked for 2026-12-12). It is part
 * of the default text, so the employee still sees and can edit it in the
 * dispatch preview. The door photo, when there is one, follows this message
 * as its own attachment.
 */
export function formatDriverOrderMessage(o: {
  specialistName: string;
  arrivalAt: string;
  durationMinutes: number;
  customerLocation: string;
  customerName?: string | null;
  customerPhone?: string;
  tripType: TripType;
  sessionLink?: string | null;
}): string {
  const arrival = ARRIVAL_FMT.format(new Date(o.arrivalAt));
  const lines = [
    "🚗 *طلب جديد*",
    "",
    `👩 الأخصائية: ${o.specialistName}`,
    `🕒 موعد الوصول: ${arrival}`,
    `⏱️ مدة الجلسة: ${formatDuration(o.durationMinutes)}`,
    `🚕 نوع الرحلة: ${TRIP_TYPE_LABEL[o.tripType]}`,
    `📍 موقع الزبونة: ${o.customerLocation}`,
  ];
  const phone = dialablePhone(o.customerPhone);
  if (phone) lines.push(`📞 رقم الزبونة: ${phone}`);
  if (o.sessionLink) {
    lines.push("", "📲 جلساتك وتأكيد البداية والنهاية:", o.sessionLink);
  }
  return lines.join("\n");
}

/**
 * A number the driver can tap to call, or null. Orders carry +E.164, but a
 * WhatsApp @lid or group id is not a number and must not read like one.
 */
function dialablePhone(value: string | null | undefined): string | null {
  const compact = (value ?? "").replace(/[\s-]/g, "");
  if (!/^\+?\d{8,15}$/.test(compact)) return null;
  // A national number ("05…") stays as it is; bare international digits get
  // their "+" so the tap dials abroad correctly.
  return compact.startsWith("+") || compact.startsWith("0") ? compact : `+${compact}`;
}

/**
 * The specialist's copy of the order — written in Arabic and translated to her
 * mother language before sending (see dispatchBooking). No price: like
 * the driver message, amounts stay owner-only.
 */
export function formatSpecialistOrderMessage(o: {
  specialistName: string;
  driverName: string;
  arrivalAt: string;
  durationMinutes: number;
  customerLocation?: string;
  customerName?: string | null;
  customerPhone?: string;
  tripType: TripType;
  note: string | null;
  /** The day's services, in the order she will perform them. */
  services?: VisitService[];
  sessionLink?: string | null;
}): string {
  const arrival = ARRIVAL_FMT.format(new Date(o.arrivalAt));
  const lines = [
    "🌸 *موعد جديد لكِ*",
    "",
    `🕒 موعد الوصول: ${arrival}`,
    `⏱️ مدة الجلسة: ${formatDuration(o.durationMinutes)}`,
    `🚕 مع السائق: ${o.driverName}`,
  ];
  // Numbered, because the order they are performed in is the plan for her day
  // — not a set she can pick from.
  const services = (o.services ?? []).filter((svc) => svc.name);
  if (services.length) {
    lines.push("", "💅 الخدمات بالترتيب:");
    services.forEach((svc, index) => {
      const length = svc.minutes > 0 ? ` (${formatDuration(svc.minutes)})` : "";
      lines.push(`${index + 1}. ${svc.name}${length}`);
    });
  }
  if (o.note) lines.push("", `📝 ملاحظة من الفريق: ${o.note}`);
  if (o.sessionLink) {
    lines.push("", "📲 جلساتك وتأكيد البداية والنهاية:", o.sessionLink);
  }
  return lines.join("\n");
}
