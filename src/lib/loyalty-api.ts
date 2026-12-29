import "server-only";
import { canonicalPhone } from "@/lib/phone";
import {
  LoyaltyError,
  applyLoyaltyChange,
  findCardByPhone,
  getLoyaltyOverview,
  getLoyaltySettings,
  getOrCreateCard,
  loadPanel,
  parseLoyaltyChange,
  parseLoyaltySettings,
  saveLoyaltySettings,
  sendLoyaltyMessage,
  type LoyaltyActor,
  type LoyaltyCardRow,
} from "@/lib/loyalty";
import type { LoyaltySettings } from "@/lib/loyalty-types";
import { walletConfigured } from "@/lib/loyalty-wallet";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";

/**
 * The loyalty endpoints' logic, shared by the web routes (cookie session) and
 * the mobile v1 routes (Bearer). Each returns a status and a JSON body; the
 * routes only authenticate and wrap.
 *
 * Who may do what: any signed-in staff member can open a customer's card,
 * create it, record a visit, undo one and hand a reward over (they are at
 * the visit). Program settings and messages to card holders are admin-only —
 * the owner's controls.
 */

export interface LoyaltyCaller extends LoyaltyActor {
  isAdmin: boolean;
}

export type LoyaltyResult = { status: number; body: unknown };

const ok = (body: unknown, status = 200): LoyaltyResult => ({ status, body });
const fail = (status: number, code: string, message: string): LoyaltyResult => ({
  status,
  body: { error: { code, message } },
});

function fromError(error: unknown, fallback: string): LoyaltyResult {
  if (error instanceof LoyaltyError) {
    const status = error.code === "LOYALTY_CARD_NOT_FOUND" ? 404 : 409;
    return fail(status, error.code, error.message);
  }
  console.error("[loyalty]", fallback, error);
  return fail(500, "LOYALTY_FAILED", fallback);
}

const panel = async (card: LoyaltyCardRow | null, settings: LoyaltySettings) =>
  ok({ ...(await loadPanel(card, settings)), walletReady: walletConfigured() });

export async function loyaltyCustomerGet(phone: string): Promise<LoyaltyResult> {
  if (!canonicalPhone(phone)) return fail(400, "INVALID_PHONE", "رقم غير صحيح");
  try {
    const [settings, card] = await Promise.all([getLoyaltySettings(), findCardByPhone(phone)]);
    return await panel(card, settings);
  } catch (error) {
    return fromError(error, "تعذّر تحميل بطاقة الولاء");
  }
}

/** Gives the customer a card (or returns the one she has). */
export async function loyaltyCustomerCreate(
  phone: string,
  input: unknown,
  caller: LoyaltyCaller,
): Promise<LoyaltyResult> {
  if (!canonicalPhone(phone)) return fail(400, "INVALID_PHONE", "رقم غير صحيح");
  try {
    const settings = await getLoyaltySettings();
    if (!settings.enabled) {
      return fail(409, "LOYALTY_DISABLED", "برنامج الولاء متوقف من الإعدادات");
    }
    let name = String((input as { name?: unknown } | null)?.name ?? "").trim() || null;
    if (!name) name = await customerNameFor(phone);
    const card = await getOrCreateCard(phone, name, caller);
    return await panel(card, settings);
  } catch (error) {
    return fromError(error, "تعذّر إنشاء البطاقة");
  }
}

export async function loyaltyCardAction(
  cardId: string,
  input: unknown,
  caller: LoyaltyCaller,
): Promise<LoyaltyResult> {
  const body = (input ?? {}) as Record<string, unknown>;
  const change = parseLoyaltyChange(body);
  if (!change) return fail(400, "BAD_ACTION", "إجراء غير معروف");
  if (!/^[0-9a-f-]{36}$/i.test(cardId)) return fail(404, "LOYALTY_CARD_NOT_FOUND", "البطاقة غير موجودة");
  const seen = (body.expected ?? {}) as Record<string, unknown>;
  const count = (value: unknown) => (Number.isInteger(value) ? (value as number) : undefined);
  try {
    const card = await applyLoyaltyChange(cardId, change, caller, {
      message: typeof body.message === "string" ? body.message : null,
      expected: { services: count(seen.services), massage: count(seen.massage) },
    });
    return await panel(card, await getLoyaltySettings());
  } catch (error) {
    return fromError(error, "تعذّر تحديث البطاقة");
  }
}

export async function loyaltyProgramGet(): Promise<LoyaltyResult> {
  try {
    const settings = await getLoyaltySettings();
    return ok({
      settings,
      walletReady: walletConfigured(),
      overview: await getLoyaltyOverview(settings),
    });
  } catch (error) {
    return fromError(error, "تعذّر تحميل برنامج الولاء");
  }
}

export async function loyaltyProgramSave(input: unknown, caller: LoyaltyCaller): Promise<LoyaltyResult> {
  if (!caller.isAdmin) return fail(403, "FORBIDDEN", "للمشرفين فقط");
  const parsed = parseLoyaltySettings(input);
  if (!parsed.ok) return fail(400, "INVALID_SETTINGS", parsed.error);
  try {
    await saveLoyaltySettings(parsed.value, caller);
    return loyaltyProgramGet();
  } catch (error) {
    return fromError(error, "تعذّر حفظ الإعدادات");
  }
}

/**
 * Sends what the admin typed, exactly as typed, to the cards' lock screens.
 * The composer shows this text, editable, before the send (AGENTS.md: true
 * confirmation); nothing is added to it here.
 */
export async function loyaltyMessageSend(input: unknown, caller: LoyaltyCaller): Promise<LoyaltyResult> {
  if (!caller.isAdmin) return fail(403, "FORBIDDEN", "للمشرفين فقط");
  const body = (input ?? {}) as { body?: unknown; cardId?: unknown };
  const cardId = typeof body.cardId === "string" && body.cardId ? body.cardId : null;
  try {
    const result = await sendLoyaltyMessage({ body: String(body.body ?? ""), cardId }, caller);
    return ok(result);
  } catch (error) {
    return fromError(error, "تعذّر إرسال الإشعار");
  }
}

/** The name the inbox knows her by, so the card is not blank. */
async function customerNameFor(phone: string): Promise<string | null> {
  const e164 = canonicalPhone(phone);
  if (!e164) return null;
  const national = e164.replace(/^\+966/, "");
  const { data } = await getAdminSupabaseClient()
    .from("conversations")
    .select("customer_name")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .ilike("customer_phone", `%${national}%`)
    .order("last_message_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const name = (data?.customer_name as string | null | undefined)?.trim();
  return name && !/^\+?\d+$/.test(name) ? name : null;
}
