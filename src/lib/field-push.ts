import "server-only";

import {
  specialistDriverArrivedCopy,
  specialistNextStepCopy,
  specialistOrderAssignedCopy,
  specialistPushTestCopy,
} from "@/lib/field-notification-copy";
import { fetchWithTimeout } from "@/lib/http-timeout";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import {
  nextFieldAction,
  type FieldOrderProgress,
  type FieldStaffRole,
} from "@/lib/field-staff";

type PushMessage = {
  to: string;
  title: string;
  body: string;
  data: Record<string, string>;
  sound: "default";
  priority: "high";
  channelId: "default";
};

type PushTicket = {
  status?: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
};

type PushReceipt = {
  status?: "ok" | "error";
  message?: string;
  details?: { error?: string };
};

export interface FieldPushDeliverySummary {
  attempted: number;
  accepted: number;
  delivered: number;
  pending: number;
  failed: number;
  errors: string[];
}

type TicketTarget = { id: string; token: string };

function pushErrorCode(item: PushTicket | PushReceipt): string {
  return item.details?.error || item.message || "UNKNOWN_PUSH_ERROR";
}

async function recordPushError(token: string, item: PushTicket | PushReceipt): Promise<void> {
  const code = pushErrorCode(item);
  const permanentlyInvalid = code === "DeviceNotRegistered";
  await getAdminSupabaseClient()
    .from("field_staff_push_tokens")
    .update({
      last_error_at: new Date().toISOString(),
      ...(permanentlyInvalid
        ? { disabled: true, disabled_reason: "DeviceNotRegistered" }
        : {}),
    })
    .eq("expo_token", token);
}

async function clearPushError(token: string): Promise<void> {
  await getAdminSupabaseClient()
    .from("field_staff_push_tokens")
    .update({ last_error_at: null })
    .eq("expo_token", token)
    .eq("disabled", false);
}

async function receiptsFor(
  targets: TicketTarget[],
): Promise<Map<string, PushReceipt>> {
  const remaining = new Set(targets.map((target) => target.id));
  const receipts = new Map<string, PushReceipt>();
  for (let attempt = 0; attempt < 3 && remaining.size; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const response = await fetchWithTimeout("https://exp.host/--/api/v2/push/getReceipts", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [...remaining] }),
    });
    if (!response.ok) throw new Error(`Expo receipt check failed with ${response.status}`);
    const payload = (await response.json().catch(() => ({}))) as {
      data?: Record<string, PushReceipt>;
    };
    for (const [id, receipt] of Object.entries(payload.data ?? {})) {
      receipts.set(id, receipt);
      remaining.delete(id);
    }
  }
  return receipts;
}

async function sendExpoMessages(
  messages: PushMessage[],
  options: { checkReceipts?: boolean } = {},
): Promise<FieldPushDeliverySummary> {
  const summary: FieldPushDeliverySummary = {
    attempted: messages.length,
    accepted: 0,
    delivered: 0,
    pending: 0,
    failed: 0,
    errors: [],
  };
  if (!messages.length) return summary;
  const targets: TicketTarget[] = [];
  for (let index = 0; index < messages.length; index += 100) {
    const chunk = messages.slice(index, index + 100);
    const response = await fetchWithTimeout("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Accept-Encoding": "gzip, deflate",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(chunk),
    });
    if (!response.ok) throw new Error(`Expo push failed with ${response.status}`);
    const payload = (await response.json().catch(() => ({}))) as { data?: PushTicket[] };
    const tickets = payload.data ?? [];
    await Promise.all(chunk.map(async (message, ticketIndex) => {
      const ticket = tickets[ticketIndex];
      if (!ticket) {
        summary.failed += 1;
        summary.errors.push("MISSING_EXPO_TICKET");
        return;
      }
      if (ticket.status === "error") {
        summary.failed += 1;
        const code = pushErrorCode(ticket);
        summary.errors.push(code);
        const token = chunk[ticketIndex]?.to;
        if (token) await recordPushError(token, ticket);
        console.error("[field-push] Expo rejected a push ticket", {
          code,
          message: ticket.message,
        });
        return;
      }
      if (ticket.status === "ok" && ticket.id) {
        summary.accepted += 1;
        targets.push({ id: ticket.id, token: message.to });
        return;
      }
      summary.failed += 1;
      summary.errors.push("INVALID_EXPO_TICKET");
    }));
  }

  if (!options.checkReceipts) {
    summary.pending = summary.accepted;
    return summary;
  }

  const receipts = await receiptsFor(targets);
  await Promise.all(targets.map(async (target) => {
    const receipt = receipts.get(target.id);
    if (!receipt) {
      summary.pending += 1;
      return;
    }
    if (receipt.status === "ok") {
      summary.delivered += 1;
      await clearPushError(target.token);
      return;
    }
    summary.failed += 1;
    const code = pushErrorCode(receipt);
    summary.errors.push(code);
    await recordPushError(target.token, receipt);
    console.error("[field-push] Expo push receipt failed", {
      code,
      message: receipt.message,
    });
  }));
  return summary;
}

function fieldMessage(
  to: string,
  input: Omit<PushMessage, "to" | "sound" | "priority" | "channelId">,
): PushMessage {
  return {
    to,
    ...input,
    sound: "default",
    priority: "high",
    channelId: "default",
  };
}

async function activeTokensForRoster(
  role: FieldStaffRole,
  rosterIds: string[]
): Promise<Map<string, string[]>> {
  if (!rosterIds.length) return new Map();
  const admin = getAdminSupabaseClient();
  const rosterColumn = role === "specialist" ? "specialist_id" : "driver_id";
  const { data: accounts } = await admin
    .from("field_staff_accounts")
    .select(`id, ${rosterColumn}`)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("role", role)
    .eq("is_active", true)
    .in(rosterColumn, rosterIds);
  const accountRows = accounts ?? [];
  if (!accountRows.length) return new Map();
  const accountToRoster = new Map(
    accountRows.map((row) => [
      row.id as string,
      (row as unknown as Record<string, unknown>)[rosterColumn] as string,
    ])
  );
  const { data: tokens } = await admin
    .from("field_staff_push_tokens")
    .select("field_staff_account_id, expo_token")
    .in("field_staff_account_id", [...accountToRoster.keys()])
    .eq("disabled", false);
  const out = new Map<string, string[]>();
  for (const row of tokens ?? []) {
    const rosterId = accountToRoster.get(row.field_staff_account_id as string);
    if (!rosterId) continue;
    const current = out.get(rosterId) ?? [];
    current.push(row.expo_token as string);
    out.set(rosterId, current);
  }
  return out;
}


interface SpecialistLanguageRow {
  nationality: string | null;
  preferredLanguage: string | null;
}

/**
 * What decides each specialist's language, keyed by roster id. Reads
 * `preferred_language` when the column exists and degrades to nationality
 * alone before its migration lands; any other failure leaves the map empty,
 * which addresses her in Arabic — the copy every push had before it was
 * localised, so a lookup problem never blocks the alert itself.
 */
async function specialistLanguageRows(
  ids: string[],
): Promise<Map<string, SpecialistLanguageRow>> {
  const out = new Map<string, SpecialistLanguageRow>();
  if (!ids.length) return out;
  const admin = getAdminSupabaseClient();
  const query = (cols: string) =>
    admin.from("specialists").select(cols).eq("restaurant_id", KIARA_RESTAURANT_ID).in("id", ids);
  let { data, error } = await query("id, nationality, preferred_language");
  if (error?.message.includes("preferred_language")) {
    ({ data, error } = await query("id, nationality"));
  }
  if (error) {
    console.error("[field-push] Could not read specialist languages", error.message);
    return out;
  }
  for (const row of (data ?? []) as unknown as Array<Record<string, unknown>>) {
    out.set(row.id as string, {
      nationality: (row.nationality as string | null) ?? null,
      preferredLanguage: (row.preferred_language as string | null) ?? null,
    });
  }
  return out;
}

/**
 * A reminder an employee wrote and sent by hand from the order screen.
 *
 * Deliberately separate from {@link notifyNextFieldStep}: that one is the
 * machine nudging whoever the step machine says is late, with wording it
 * chose. This carries the text the employee approved, verbatim, to the person
 * she picked — which is the whole point of her opening the composer.
 */
export async function notifyFieldStaffReminder(input: {
  orderId: string;
  role: FieldStaffRole;
  rosterId: string;
  title: string;
  body: string;
}): Promise<FieldPushDeliverySummary> {
  const tokens = await activeTokensForRoster(input.role, [input.rosterId]);
  return sendExpoMessages(
    (tokens.get(input.rosterId) ?? []).map((to) =>
      fieldMessage(to, {
        title: input.title,
        body: input.body,
        data: {
          type: "field_order",
          orderId: input.orderId,
          url: `/field/orders/${input.orderId}`,
        },
      }),
    ),
  );
}

/** Whether a roster member has at least one live device registered. */
export async function fieldStaffHasPushTokens(
  role: FieldStaffRole,
  rosterId: string,
): Promise<boolean> {
  const tokens = await activeTokensForRoster(role, [rosterId]);
  return (tokens.get(rosterId) ?? []).length > 0;
}

export async function notifyFieldOrderAssigned(input: {
  orderId: string;
  customerName: string | null;
  specialistIds: string[];
  /**
   * Null tells only the specialists: a colleague joining a visit already on
   * the road is not a new trip for its driver.
   */
  driverId: string | null;
  /** A re-nudge from the orders screen, not the first time they are told. */
  repeat?: boolean;
}): Promise<FieldPushDeliverySummary> {
  const [specialistTokens, driverTokens] = await Promise.all([
    activeTokensForRoster("specialist", input.specialistIds),
    input.driverId
      ? activeTokensForRoster("driver", [input.driverId])
      : Promise.resolve(new Map<string, string[]>()),
  ]);
  const name = input.customerName || "العميلة";
  const languages = await specialistLanguageRows(input.specialistIds);
  const data = { type: "field_order", orderId: input.orderId, url: `/field/orders/${input.orderId}` };
  const messages: PushMessage[] = [
    ...input.specialistIds.flatMap((specialistId) => {
      const copy = specialistOrderAssignedCopy({
        specialistId,
        nationality: languages.get(specialistId)?.nationality,
        preferredLanguage: languages.get(specialistId)?.preferredLanguage,
        customerName: input.customerName,
        repeat: input.repeat,
      });
      return (specialistTokens.get(specialistId) ?? []).map((to) =>
        fieldMessage(to, { ...copy, data }),
      );
    }),
    ...(input.driverId ? driverTokens.get(input.driverId) ?? [] : []).map((to) => fieldMessage(to, {
      title: input.repeat ? "تذكير برحلتك" : "رحلة جديدة لك",
      body: `افتح تفاصيل طلب ${name} وأكّد الرحلة.`,
      data,
    })),
  ];
  return sendExpoMessages(messages);
}

/**
 * The driver's required "I've arrived at the specialist" step. Notifies only
 * the specialist so she knows her ride is waiting and can confirm pickup.
 */
export async function notifyFieldDriverArrived(input: {
  orderId: string;
  specialistId: string | null;
  secondSpecialistId?: string | null;
  customerName: string | null;
}): Promise<FieldPushDeliverySummary> {
  const specialistIds = [input.specialistId, input.secondSpecialistId].filter(
    (value): value is string => Boolean(value),
  );
  if (!specialistIds.length) return sendExpoMessages([]);
  const tokens = await activeTokensForRoster("specialist", specialistIds);
  const languages = await specialistLanguageRows(specialistIds);
  return sendExpoMessages(
    specialistIds.flatMap((specialistId) => {
      const copy = specialistDriverArrivedCopy({
        specialistId,
        nationality: languages.get(specialistId)?.nationality,
        preferredLanguage: languages.get(specialistId)?.preferredLanguage,
        customerName: input.customerName,
      });
      return (tokens.get(specialistId) ?? []).map((to) =>
        fieldMessage(to, {
          ...copy,
          data: { type: "field_order", orderId: input.orderId, url: `/field/orders/${input.orderId}` },
        }),
      );
    })
  );
}

export async function notifyNextFieldStep(input: {
  orderId: string;
  specialistId: string | null;
  secondSpecialistId?: string | null;
  driverId: string | null;
  returnDriverId?: string | null;
  secondReturnDriverId?: string | null;
  tripType?: "one_way" | "round_trip";
  progress: FieldOrderProgress;
}): Promise<FieldPushDeliverySummary> {
  const next = nextFieldAction(input.progress);
  const rosterIds = next.role === "specialist"
    ? [input.specialistId, input.secondSpecialistId].filter(
        (value): value is string => Boolean(value),
      )
    : next.action === "driver_return"
      ? [...new Set([
          input.returnDriverId ??
            (input.tripType === "round_trip" ? input.driverId : null),
          input.secondReturnDriverId,
        ].filter((value): value is string => Boolean(value)))]
      : input.driverId ? [input.driverId] : [];
  if (!next.role || !next.label || !rosterIds.length) return sendExpoMessages([]);
  const [tokens, languages] = await Promise.all([
    activeTokensForRoster(next.role, rosterIds),
    // Drivers are always addressed in Arabic; only specialists are localised.
    next.role === "specialist"
      ? specialistLanguageRows(rosterIds)
      : Promise.resolve(new Map<string, SpecialistLanguageRow>()),
  ]);
  const data = { type: "field_order", orderId: input.orderId, url: `/field/orders/${input.orderId}` };
  return sendExpoMessages(
    rosterIds.flatMap((rosterId) => {
      const localised = next.role === "specialist"
        ? specialistNextStepCopy({
            specialistId: rosterId,
            nationality: languages.get(rosterId)?.nationality,
            preferredLanguage: languages.get(rosterId)?.preferredLanguage,
            action: next.action,
          })
        : null;
      const copy = localised ?? { title: "الخطوة التالية جاهزة", body: next.label! };
      return (tokens.get(rosterId) ?? []).map((to) => fieldMessage(to, { ...copy, data }));
    })
  );
}

/** Sends a self-test and waits briefly for the APNs/FCM delivery receipt. */
export async function testFieldPushDelivery(
  accountId: string,
  deviceId: string,
  /** Present for a specialist, so the test arrives in the language she reads. */
  specialist?: { rosterId: string; nationality: string | null; preferredLanguage: string | null },
): Promise<FieldPushDeliverySummary> {
  const copy = specialist
    ? specialistPushTestCopy({
        specialistId: specialist.rosterId,
        nationality: specialist.nationality,
        preferredLanguage: specialist.preferredLanguage,
      })
    : { title: "اختبار إشعارات كيارا", body: "الإشعارات تعمل على هذا الجهاز." };
  const { data: tokens, error } = await getAdminSupabaseClient()
    .from("field_staff_push_tokens")
    .select("expo_token")
    .eq("field_staff_account_id", accountId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("device_id", deviceId)
    .eq("disabled", false);
  if (error) throw new Error(error.message);
  return sendExpoMessages(
    (tokens ?? []).map((row) => fieldMessage(row.expo_token as string, {
      ...copy,
      data: { type: "field_push_test", url: "/field/account" },
    })),
    { checkReceipts: true },
  );
}

export async function registerFieldPushToken(input: {
  accountId: string;
  expoToken: string;
  deviceId: string;
}): Promise<void> {
  if (!/^(Exponent|Expo)PushToken\[[^\]]+\]$/.test(input.expoToken)) {
    throw new Error("رمز الإشعارات غير صحيح");
  }
  if (input.deviceId.trim().length < 8 || input.deviceId.length > 200) {
    throw new Error("معرّف الجهاز غير صحيح");
  }
  const admin = getAdminSupabaseClient();
  const { error: cleanupError } = await admin
    .from("field_staff_push_tokens")
    .delete()
    .eq("expo_token", input.expoToken)
    .neq("field_staff_account_id", input.accountId);
  if (cleanupError) throw new Error(cleanupError.message);
  const { error } = await admin.from("field_staff_push_tokens").upsert(
    {
      field_staff_account_id: input.accountId,
      restaurant_id: KIARA_RESTAURANT_ID,
      expo_token: input.expoToken,
      device_id: input.deviceId.trim(),
      disabled: false,
      disabled_reason: null,
      last_error_at: null,
    },
    { onConflict: "field_staff_account_id,device_id" }
  );
  if (error) throw new Error(error.message);
}

export async function unregisterFieldPushToken(input: {
  accountId: string;
  deviceId: string;
}): Promise<void> {
  const { error } = await getAdminSupabaseClient()
    .from("field_staff_push_tokens")
    .update({ disabled: true, disabled_reason: "logout" })
    .eq("field_staff_account_id", input.accountId)
    .eq("device_id", input.deviceId);
  if (error) throw new Error(error.message);
}

/** Disable one physical device after its authenticated session has expired. */
export async function revokeFieldPushTokenByIdentity(input: {
  expoToken: string;
  deviceId: string;
}): Promise<void> {
  const { error } = await getAdminSupabaseClient()
    .from("field_staff_push_tokens")
    .update({ disabled: true, disabled_reason: "session_ended" })
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("expo_token", input.expoToken)
    .eq("device_id", input.deviceId);
  if (error) throw new Error(error.message);
}

export async function notifyFieldOrderUpdated(input: {
  orderId: string;
  customerName: string | null;
  specialistId: string | null;
  secondSpecialistId?: string | null;
  driverId: string | null;
  returnDriverId?: string | null;
  secondReturnDriverId?: string | null;
  changesSummary?: string;
  /**
   * Copy already localised to the specialist's language. When omitted the
   * specialist is addressed in Arabic like the driver. The driver copy is
   * always Arabic.
   */
  specialistCopy?: { title: string; body: string };
}): Promise<FieldPushDeliverySummary> {
  const specialistIds = [input.specialistId, input.secondSpecialistId].filter(
    (value): value is string => Boolean(value),
  );
  const driverIds = [...new Set([
    input.driverId,
    input.returnDriverId,
    input.secondReturnDriverId,
  ].filter(
    (value): value is string => Boolean(value),
  ))];
  const [specialistTokens, driverTokens] = await Promise.all([
    specialistIds.length ? activeTokensForRoster("specialist", specialistIds) : Promise.resolve(new Map<string, string[]>()),
    driverIds.length ? activeTokensForRoster("driver", driverIds) : Promise.resolve(new Map<string, string[]>()),
  ]);
  const name = input.customerName || "العميلة";
  const bodyText = input.changesSummary || `تم تعديل تفاصيل طلب ${name}. يرجى المراجعة.`;
  const data = { type: "field_order", orderId: input.orderId, url: `/field/orders/${input.orderId}` };
  const messages: PushMessage[] = [
    ...specialistIds.flatMap((specialistId) =>
      (specialistTokens.get(specialistId) ?? []).map((to) => fieldMessage(to, {
        title: input.specialistCopy?.title ?? "تعديل في طلبكِ",
        body: input.specialistCopy?.body ?? bodyText,
        data,
      })),
    ),
    ...driverIds.flatMap((driverId) =>
      (driverTokens.get(driverId) ?? []).map((to) =>
        fieldMessage(to, {
          title: driverId === input.returnDriverId || driverId === input.secondReturnDriverId
            ? "رحلة عودة جديدة لك"
            : "تعديل في رحلتك",
          body:
            driverId === input.returnDriverId || driverId === input.secondReturnDriverId
              ? `ستعيد الأخصائية من منزل ${name}. افتح الطلب عند انتهاء الخدمة.`
              : bodyText,
          data,
        }),
      ),
    ),
  ];
  return sendExpoMessages(messages);
}

export async function notifyFieldOrderCancelled(input: {
  orderId: string;
  customerName: string | null;
  specialistId: string | null;
  secondSpecialistId?: string | null;
  driverId: string | null;
  returnDriverId?: string | null;
  secondReturnDriverId?: string | null;
  /**
   * Copy already localised to the specialist's language. When omitted the
   * specialist is addressed in Arabic like the driver. The driver copy is
   * always Arabic.
   */
  specialistCopy?: { title: string; body: string };
  driverCopy?: { title: string; body: string };
}): Promise<FieldPushDeliverySummary> {
  const specialistIds = [input.specialistId, input.secondSpecialistId].filter(
    (value): value is string => Boolean(value),
  );
  const driverIds = [...new Set([
    input.driverId,
    input.returnDriverId,
    input.secondReturnDriverId,
  ].filter(
    (value): value is string => Boolean(value),
  ))];
  const [specialistTokens, driverTokens] = await Promise.all([
    specialistIds.length ? activeTokensForRoster("specialist", specialistIds) : Promise.resolve(new Map<string, string[]>()),
    driverIds.length ? activeTokensForRoster("driver", driverIds) : Promise.resolve(new Map<string, string[]>()),
  ]);
  const name = input.customerName || "العميلة";
  const data = { type: "field_order", orderId: input.orderId, url: `/field/orders/${input.orderId}` };
  const messages: PushMessage[] = [
    ...specialistIds.flatMap((specialistId) =>
      (specialistTokens.get(specialistId) ?? []).map((to) => fieldMessage(to, {
        title: input.specialistCopy?.title ?? "إلغاء الطلب",
        body: input.specialistCopy?.body ?? `تم إلغاء طلب ${name}.`,
        data,
      })),
    ),
    ...driverIds.flatMap((driverId) =>
      (driverTokens.get(driverId) ?? []).map((to) =>
        fieldMessage(to, {
          title: input.driverCopy?.title ?? "إلغاء الرحلة",
          body: input.driverCopy?.body ?? `تم إلغاء رحلة ${name}.`,
          data,
        }),
      ),
    ),
  ];
  return sendExpoMessages(messages);
}

/**
 * Asks the driver's phone to show its "allow location" window.
 *
 * The title and body are exactly what the employee approved in the composer.
 * On an updated app the notification opens the permission window directly;
 * on an older one a tap simply opens the account screen, so it can never
 * strand anyone on a broken route.
 */
export async function notifyDriverLocationRequest(input: {
  orderId: string;
  driverId: string;
  title: string;
  body: string;
}): Promise<FieldPushDeliverySummary> {
  const tokens = await activeTokensForRoster("driver", [input.driverId]);
  return sendExpoMessages(
    (tokens.get(input.driverId) ?? []).map((to) =>
      fieldMessage(to, {
        title: input.title,
        body: input.body,
        data: {
          type: "location_permission_request",
          orderId: input.orderId,
          url: "/field/account",
        },
      }),
    ),
    { checkReceipts: true },
  );
}

/** Whether a push can reach this driver at all (an active, registered phone). */
export async function driverCanReceivePush(driverId: string): Promise<boolean> {
  const tokens = await activeTokensForRoster("driver", [driverId]);
  return (tokens.get(driverId) ?? []).length > 0;
}
