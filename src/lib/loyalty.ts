import "server-only";
import { randomBytes } from "node:crypto";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { canonicalPhone } from "@/lib/phone";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { pushWalletUpdate } from "@/lib/loyalty-wallet";
import {
  DEFAULT_LOYALTY_SETTINGS,
  LOYALTY_MESSAGE_MAX,
  LOYALTY_VISIT_MAX,
  TRACK_TITLE,
  arNumber,
  bookingTrack,
  isAddOn,
  rewardClaimedNotice,
  trackCount,
  type LoyaltyBooking,
  type LoyaltyCardView,
  type LoyaltyHeldReward,
  type LoyaltyPanelData,
  type LoyaltyProgramView,
  type LoyaltySettings,
  type LoyaltyTrack,
  type LoyaltyTrackView,
} from "@/lib/loyalty-types";

/**
 * Kiara's loyalty card — the server side.
 *
 * One card per customer phone, with two rows of stamps (services, massage) and
 * a welcome discount. Staff create it, record visits and hand rewards over;
 * the customer reads it through her link or Wallet, and claims a full row.
 * All stamp arithmetic runs in the `loyalty_apply` database function under a
 * row lock — never read-modify-write here.
 *
 * Every change that alters what the pass shows calls `pushWalletUpdate`, which
 * asks Apple to tell the customer's phone to fetch the new pass.
 */

export interface LoyaltyActor {
  userId: string;
  teamMemberId: string | null;
}

export interface LoyaltyCardRow {
  id: string;
  restaurant_id: string;
  customer_phone: string;
  customer_name: string | null;
  public_token: string;
  serial_number: string;
  auth_token: string;
  services_stamps: number;
  services_full_until: string | null;
  massage_stamps: number;
  massage_full_until: string | null;
  lifetime_visits: number;
  welcome_percent: number;
  welcome_until: string | null;
  last_message: string | null;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
  wallet_added_at: string | null;
}

const CARD_COLUMNS =
  "id, restaurant_id, customer_phone, customer_name, public_token, serial_number, auth_token, services_stamps, services_full_until, massage_stamps, massage_full_until, lifetime_visits, welcome_percent, welcome_until, last_message, last_message_at, created_at, updated_at, wallet_added_at";

const token = (bytes: number) => randomBytes(bytes).toString("base64url");

// ---------------------------------------------------------------- settings

export async function getLoyaltySettings(): Promise<LoyaltySettings> {
  const { data, error } = await getAdminSupabaseClient()
    .from("loyalty_settings")
    .select(
      "enabled, card_title, terms, welcome_percent, welcome_days, services_required, services_reward, services_reward_days, massage_required, massage_reward, massage_reward_days",
    )
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { ...DEFAULT_LOYALTY_SETTINGS };
  return {
    enabled: data.enabled,
    cardTitle: data.card_title,
    terms: data.terms ?? "",
    welcomePercent: data.welcome_percent,
    welcomeDays: data.welcome_days,
    servicesRequired: data.services_required,
    servicesReward: data.services_reward,
    servicesRewardDays: data.services_reward_days,
    massageRequired: data.massage_required,
    massageReward: data.massage_reward,
    massageRewardDays: data.massage_reward_days,
  };
}

export function parseLoyaltySettings(
  input: unknown,
): { ok: true; value: LoyaltySettings } | { ok: false; error: string } {
  const body = (input ?? {}) as Record<string, unknown>;
  const cardTitle = String(body.cardTitle ?? "").trim();
  if (!cardTitle || cardTitle.length > 40) {
    return { ok: false, error: "اكتبي اسم البطاقة (حتى ٤٠ حرفاً)" };
  }
  const numbers = {
    welcomePercent: [0, 90, "نسبة خصم الترحيب"],
    welcomeDays: [1, 365, "مدة خصم الترحيب"],
    servicesRequired: [2, 12, "عدد الخدمات"],
    servicesRewardDays: [0, 365, "مدة مكافأة الخدمات"],
    massageRequired: [2, 12, "عدد جلسات المساج"],
    massageRewardDays: [0, 365, "مدة مكافأة المساج"],
  } as const;
  const parsed = {} as Record<keyof typeof numbers, number>;
  for (const key of Object.keys(numbers) as (keyof typeof numbers)[]) {
    const [min, max, label] = numbers[key];
    const value = Number(body[key]);
    if (!Number.isInteger(value) || value < min || value > max) {
      return { ok: false, error: `${label}: رقم بين ${arNumber(min)} و${arNumber(max)}` };
    }
    parsed[key] = value;
  }
  const servicesReward = String(body.servicesReward ?? "").trim();
  const massageReward = String(body.massageReward ?? "").trim();
  if (!servicesReward || !massageReward || servicesReward.length > 40 || massageReward.length > 40) {
    return { ok: false, error: "اكتبي المكافأة المجانية لكل صف (حتى ٤٠ حرفاً)" };
  }
  return {
    ok: true,
    value: {
      enabled: body.enabled !== false,
      cardTitle,
      terms: String(body.terms ?? "").trim().slice(0, 600),
      ...parsed,
      servicesReward,
      massageReward,
    },
  };
}

/**
 * Saves the program and refreshes every installed pass, since the title,
 * reward and stamp count are all printed on it.
 */
export async function saveLoyaltySettings(
  value: LoyaltySettings,
  actor: LoyaltyActor,
): Promise<LoyaltySettings> {
  const supabase = getAdminSupabaseClient();
  const { error } = await supabase.from("loyalty_settings").upsert({
    restaurant_id: KIARA_RESTAURANT_ID,
    enabled: value.enabled,
    card_title: value.cardTitle,
    welcome_percent: value.welcomePercent,
    welcome_days: value.welcomeDays,
    services_required: value.servicesRequired,
    services_reward: value.servicesReward,
    services_reward_days: value.servicesRewardDays,
    massage_required: value.massageRequired,
    massage_reward: value.massageReward,
    massage_reward_days: value.massageRewardDays,
    terms: value.terms || null,
    updated_by: actor.teamMemberId,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;

  const { data: touched } = await supabase
    .from("loyalty_cards")
    .update({ updated_at: new Date().toISOString() })
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .not("wallet_added_at", "is", null)
    .select("serial_number");
  await pushWalletUpdate((touched ?? []).map((row) => row.serial_number));
  return value;
}

// ------------------------------------------------------------------- cards

export async function findCardByPhone(phone: string): Promise<LoyaltyCardRow | null> {
  const e164 = canonicalPhone(phone);
  if (!e164) return null;
  const { data, error } = await getAdminSupabaseClient()
    .from("loyalty_cards")
    .select(CARD_COLUMNS)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("customer_phone", e164)
    .maybeSingle();
  if (error) throw error;
  return (data as LoyaltyCardRow | null) ?? null;
}

async function findCard(
  column: "id" | "public_token" | "serial_number",
  value: string,
): Promise<LoyaltyCardRow | null> {
  const { data, error } = await getAdminSupabaseClient()
    .from("loyalty_cards")
    .select(CARD_COLUMNS)
    .eq(column, value)
    .maybeSingle();
  if (error) throw error;
  return (data as LoyaltyCardRow | null) ?? null;
}

export async function findCardByToken(publicToken: string): Promise<LoyaltyCardRow | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(publicToken)) return null;
  return findCard("public_token", publicToken);
}

export async function findCardBySerial(serial: string): Promise<LoyaltyCardRow | null> {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(serial)) return null;
  return findCard("serial_number", serial);
}

/** The customer's card, made on first use. Safe to call twice at once. */
export async function getOrCreateCard(
  phone: string,
  name: string | null,
  actor: LoyaltyActor,
): Promise<LoyaltyCardRow> {
  const e164 = canonicalPhone(phone);
  if (!e164) throw new LoyaltyError("INVALID_PHONE", "رقم غير صحيح");

  const existing = await findCardByPhone(e164);
  if (existing) {
    if (!existing.customer_name && name?.trim()) {
      await getAdminSupabaseClient()
        .from("loyalty_cards")
        .update({ customer_name: name.trim().slice(0, 80) })
        .eq("id", existing.id);
      existing.customer_name = name.trim().slice(0, 80);
    }
    return existing;
  }

  const supabase = getAdminSupabaseClient();
  const { welcomePercent, welcomeDays } = await getLoyaltySettings();
  const { data, error } = await supabase
    .from("loyalty_cards")
    .upsert(
      {
        restaurant_id: KIARA_RESTAURANT_ID,
        customer_phone: e164,
        customer_name: name?.trim().slice(0, 80) || null,
        public_token: token(18),
        serial_number: `kiara-${token(12)}`,
        auth_token: token(24),
        welcome_percent: welcomePercent,
        welcome_until: welcomePercent > 0 ? daysFromNow(welcomeDays) : null,
        created_by: actor.teamMemberId,
      },
      { onConflict: "restaurant_id,customer_phone", ignoreDuplicates: true },
    )
    .select(CARD_COLUMNS)
    .maybeSingle();
  if (error) throw error;

  // ignoreDuplicates returns nothing when another request won the race.
  const card = (data as LoyaltyCardRow | null) ?? (await findCardByPhone(e164));
  if (!card) throw new Error("loyalty card insert returned no row");
  if (data) {
    await supabase.from("loyalty_events").insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      card_id: card.id,
      kind: "enrolled",
      actor_user_id: actor.userId,
      actor_team_member_id: actor.teamMemberId,
    });
  }
  return card;
}

const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

export class LoyaltyError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const APPLY_ERRORS: Record<string, string> = {
  LOYALTY_CARD_NOT_FOUND: "البطاقة غير موجودة",
  LOYALTY_NOTHING_TO_ADD: "حددي خدمة واحدة على الأقل",
  LOYALTY_NOTHING_TO_UNDO: "لا توجد زيارة لإلغائها",
  LOYALTY_UNDO_USED: "استُخدمت أختام هذه الزيارة في مكافأة، فلا يمكن إلغاؤها",
  LOYALTY_REWARD_NOT_READY: "المكافأة لم تكتمل بعد أو انتهت مدتها",
  LOYALTY_BOOKING_COUNTED: "سُجّل أحد هذه الحجوزات من قبل. راجعي الحجوزات ثم أعيدي المحاولة",
  LOYALTY_CARD_CHANGED: "تغيّرت أختام البطاقة قبل الحفظ. راجعي العدد ونص الإشعار ثم أعيدي المحاولة",
};

export type LoyaltyChange =
  | { kind: "visit"; services: number; massage: number; bookings: string[] }
  | { kind: "visit_undo" }
  | { kind: "reward_redeemed"; track: LoyaltyTrack };

/** Reads a change from a request body; null when it is not one. */
export function parseLoyaltyChange(input: Record<string, unknown>): LoyaltyChange | null {
  if (input.kind === "visit_undo") return { kind: "visit_undo" };
  if (input.kind === "reward_redeemed") {
    return isTrack(input.track) ? { kind: "reward_redeemed", track: input.track } : null;
  }
  if (input.kind !== "visit") return null;
  const count = (value: unknown) =>
    Number.isInteger(value) && (value as number) >= 0 && (value as number) <= LOYALTY_VISIT_MAX
      ? (value as number)
      : null;
  const services = count(input.services);
  const massage = count(input.massage);
  if (services === null || massage === null) return null;
  const bookings = Array.isArray(input.bookings)
    ? input.bookings.filter((id): id is string => typeof id === "string").slice(0, 60)
    : [];
  return { kind: "visit", services, massage, bookings };
}

export const isTrack = (value: unknown): value is LoyaltyTrack =>
  value === "services" || value === "massage";

export interface LoyaltyChangeOptions {
  /** The notice staff approved; shows on the lock screen and the card. */
  message?: string | null;
  /** The stamps staff were looking at when they approved it. */
  expected?: Partial<Record<LoyaltyTrack, number>> | null;
}

async function applyChange(
  cardId: string,
  change: LoyaltyChange | { kind: "reward_claimed"; track: LoyaltyTrack },
  actor: LoyaltyActor | null,
  options: LoyaltyChangeOptions = {},
): Promise<LoyaltyCardRow> {
  const message = options.message?.trim() || null;
  if (message && message.length > LOYALTY_MESSAGE_MAX) {
    throw new LoyaltyError("MESSAGE_TOO_LONG", `الإشعار حتى ${LOYALTY_MESSAGE_MAX} حرفاً`);
  }
  const { data, error } = await getAdminSupabaseClient().rpc("loyalty_apply", {
    p_card_id: cardId,
    p_kind: change.kind,
    p_actor_user_id: actor?.userId ?? null,
    p_actor_team_member_id: actor?.teamMemberId ?? null,
    p_message: message,
    p_track: "track" in change ? change.track : null,
    p_services: change.kind === "visit" ? change.services : 0,
    p_massage: change.kind === "visit" ? change.massage : 0,
    p_bookings: change.kind === "visit" ? change.bookings : null,
    p_expected_services: options.expected?.services ?? null,
    p_expected_massage: options.expected?.massage ?? null,
  });
  if (error) {
    const code = Object.keys(APPLY_ERRORS).find((key) => error.message.includes(key));
    if (code) throw new LoyaltyError(code, APPLY_ERRORS[code]);
    throw error;
  }
  const card = data as LoyaltyCardRow;
  await pushWalletUpdate([card.serial_number]);
  return card;
}

export async function applyLoyaltyChange(
  cardId: string,
  change: LoyaltyChange,
  actor: LoyaltyActor,
  options: LoyaltyChangeOptions = {},
): Promise<LoyaltyCardRow> {
  if (change.kind === "visit" && change.bookings.length) {
    const card = await findCard("id", cardId);
    if (!card) throw new LoyaltyError("LOYALTY_CARD_NOT_FOUND", APPLY_ERRORS.LOYALTY_CARD_NOT_FOUND);
    const { data, error } = await getAdminSupabaseClient()
      .from("rekaz_reservations")
      .select("source_id")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .eq("customer_phone", card.customer_phone)
      .in("source_id", change.bookings);
    if (error) throw error;
    if ((data ?? []).length !== new Set(change.bookings).size) {
      throw new LoyaltyError("LOYALTY_BAD_BOOKING", "أحد الحجوزات ليس لهذه العميلة. حدّثي الصفحة");
    }
  }
  return applyChange(cardId, change, actor, options);
}

/**
 * «احصلي على المكافأة», tapped by the customer on her own card: that row starts
 * again and the reward waits for staff to hand it over. Her card token is the
 * credential, and she can only claim what she has earned. `seen` is the count
 * on her screen, which makes a double tap claim once.
 */
export async function claimReward(
  publicToken: string,
  track: LoyaltyTrack,
  seen: number,
): Promise<LoyaltyCardRow> {
  const card = await findCardByToken(publicToken);
  if (!card) throw new LoyaltyError("LOYALTY_CARD_NOT_FOUND", APPLY_ERRORS.LOYALTY_CARD_NOT_FOUND);
  const row = trackViews(card, await getLoyaltySettings()).find((item) => item.key === track)!;
  return applyChange(card.id, { kind: "reward_claimed", track }, null, {
    message: rewardClaimedNotice(row.rewardText, row.readyUntil).slice(0, LOYALTY_MESSAGE_MAX),
    expected: { [track]: seen },
  });
}

// ---------------------------------------------------------------- bookings

/** A booking from before this is old history, not a visit nobody recorded. */
const BOOKING_DAYS = 60;

/**
 * Her Rekaz bookings not yet turned into stamps, newest first, from the synced
 * copy (`rekaz_reservations`). Only from the day her card was made: earlier
 * visits were before she joined.
 */
export async function listUncountedBookings(card: LoyaltyCardRow): Promise<LoyaltyBooking[]> {
  const supabase = getAdminSupabaseClient();
  const joined = riyadhMidnight(Date.parse(card.created_at));
  const from = new Date(Math.max(joined, Date.now() - BOOKING_DAYS * 86_400_000));
  const until = new Date(riyadhMidnight(Date.now()) + 86_400_000);
  const [bookings, counted] = await Promise.all([
    supabase
      .from("rekaz_reservations")
      .select("source_id, arrival_at, status, payload")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .eq("customer_phone", card.customer_phone)
      .is("removed_at", null)
      .neq("status", "Cancelled")
      .gte("arrival_at", from.toISOString())
      .lt("arrival_at", until.toISOString())
      .order("arrival_at", { ascending: false })
      .limit(40),
    supabase.from("loyalty_counted_bookings").select("source_id").eq("card_id", card.id),
  ]);
  if (bookings.error) throw bookings.error;
  if (counted.error) throw counted.error;
  const done = new Set((counted.data ?? []).map((row) => row.source_id));
  return (bookings.data ?? [])
    .filter((row) => !done.has(row.source_id))
    .map((row) => {
      const payload = (row.payload ?? {}) as {
        service?: string;
        quantity?: number;
        payment?: string;
        amount?: number;
      };
      const service = payload.service?.trim() || "خدمة";
      const paid = payload.payment === "Paid";
      return {
        id: row.source_id,
        service,
        at: row.arrival_at,
        quantity: Math.max(1, Math.round(Number(payload.quantity) || 1)),
        paid,
        track: bookingTrack(service),
        suggested: paid && Number(payload.amount) > 0 && !isAddOn(service),
      };
    });
}

/** Riyadh is UTC+3 all year. */
function riyadhMidnight(ms: number): number {
  const offset = 3 * 3_600_000;
  return Math.floor((ms + offset) / 86_400_000) * 86_400_000 - offset;
}

const EVENT_LABEL: Record<string, string> = {
  enrolled: "إنشاء البطاقة",
  visit: "تسجيل زيارة",
  visit_undo: "إلغاء زيارة",
  reward_claimed: "طلبت المكافأة",
  reward_redeemed: "تسليم المكافأة",
  reward_expired: "انتهت مدة المكافأة",
  message: "إشعار",
  invited: "إرسال البطاقة في المحادثة",
};

async function listCardEvents(cardId: string, limit = 15): Promise<LoyaltyPanelData["events"]> {
  const { data, error } = await getAdminSupabaseClient()
    .from("loyalty_events")
    .select("id, kind, track, services_added, massage_added, undone_at, created_at, team_members(full_name)")
    .eq("card_id", cardId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map((row) => {
    const member = row.team_members as { full_name?: string | null } | { full_name?: string | null }[] | null;
    const actorName = Array.isArray(member) ? member[0]?.full_name : member?.full_name;
    const added = (["services", "massage"] as const)
      .map((track) => ({ track, n: track === "services" ? row.services_added : row.massage_added }))
      .filter((item) => item.n > 0)
      .map((item) => trackCount(item.track, item.n))
      .join("، ");
    const about = added || (isTrack(row.track) ? TRACK_TITLE[row.track] : "");
    return {
      id: row.id,
      label: [EVENT_LABEL[row.kind] ?? row.kind, about].filter(Boolean).join(": ") +
        (row.undone_at ? " (ملغاة)" : ""),
      createdAt: row.created_at,
      actorName: actorName ?? null,
    };
  });
}

// ---------------------------------------------------------------- the view

export function appOrigin(): string | null {
  const explicit = process.env.KIARA_APP_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
  return vercel ? `https://${vercel.replace(/\/+$/, "")}` : null;
}

export function cardLink(publicToken: string): string {
  return `${appOrigin() ?? ""}/card/${publicToken}`;
}

export function toProgramView(settings: LoyaltySettings): LoyaltyProgramView {
  return {
    cardTitle: settings.cardTitle,
    terms: settings.terms,
    welcome:
      settings.welcomePercent > 0
        ? { percent: settings.welcomePercent, days: settings.welcomeDays }
        : null,
    tracks: [
      {
        key: "services",
        required: settings.servicesRequired,
        rewardText: settings.servicesReward,
        rewardDays: settings.servicesRewardDays,
      },
      {
        key: "massage",
        required: settings.massageRequired,
        rewardText: settings.massageReward,
        rewardDays: settings.massageRewardDays,
      },
    ],
  };
}

/**
 * Both rows as they stand now. A full row past its limit reads as started
 * again, which is what `loyalty_apply` does to it on the next change.
 */
export function trackViews(card: LoyaltyCardRow, settings: LoyaltySettings): LoyaltyTrackView[] {
  const now = Date.now();
  return toProgramView(settings).tracks.map(({ key, required, rewardText }) => {
    const saved = key === "services" ? card.services_stamps : card.massage_stamps;
    const until = key === "services" ? card.services_full_until : card.massage_full_until;
    const expired = saved >= required && until !== null && Date.parse(until) < now;
    const stamps = expired ? saved % required : saved;
    const ready = stamps >= required;
    return {
      key,
      title: TRACK_TITLE[key],
      stamps,
      required,
      left: Math.max(0, required - stamps),
      ready,
      readyUntil: ready ? until : null,
      rewardText,
    };
  });
}

export function welcomeOf(card: LoyaltyCardRow): LoyaltyCardView["welcome"] {
  if (card.welcome_percent < 1 || !card.welcome_until) return null;
  if (Date.parse(card.welcome_until) < Date.now()) return null;
  return { percent: card.welcome_percent, until: card.welcome_until };
}

/** Rewards she claimed and can still use, oldest first. */
export async function listHeldRewards(cardId: string): Promise<LoyaltyHeldReward[]> {
  const { data, error } = await getAdminSupabaseClient()
    .from("loyalty_rewards")
    .select("id, track, reward_text, expires_at")
    .eq("card_id", cardId)
    .is("redeemed_at", null)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? [])
    .filter((row) => !row.expires_at || Date.parse(row.expires_at) >= Date.now())
    .map((row) => ({
      id: row.id,
      track: row.track as LoyaltyTrack,
      rewardText: row.reward_text,
      until: row.expires_at,
    }));
}

/** Whether the card is in a phone's Wallet right now (removing it unregisters). */
export async function isInWallet(serialNumber: string): Promise<boolean> {
  const { data, error } = await getAdminSupabaseClient()
    .from("loyalty_wallet_registrations")
    .select("device_library_id")
    .eq("serial_number", serialNumber)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Everything the staff screens show about one customer's card. */
export async function loadPanel(
  card: LoyaltyCardRow | null,
  settings: LoyaltySettings,
): Promise<Omit<LoyaltyPanelData, "walletReady">> {
  const base = { enabled: settings.enabled, program: toProgramView(settings) };
  if (!card) return { ...base, card: null, bookings: [], events: [] };

  const supabase = getAdminSupabaseClient();
  const [held, events, bookings, redeemed, visits] = await Promise.all([
    listHeldRewards(card.id),
    listCardEvents(card.id),
    // The card still works by hand when the booking copy cannot be read.
    listUncountedBookings(card).catch((error) => {
      console.error("[loyalty] could not read bookings", error);
      return [];
    }),
    supabase
      .from("loyalty_rewards")
      .select("id", { count: "exact", head: true })
      .eq("card_id", card.id)
      .not("redeemed_at", "is", null),
    supabase
      .from("loyalty_events")
      .select("id", { count: "exact", head: true })
      .eq("card_id", card.id)
      .eq("kind", "visit")
      .is("undone_at", null),
  ]);
  return {
    ...base,
    bookings,
    events,
    card: {
      id: card.id,
      customerPhone: card.customer_phone,
      customerName: card.customer_name,
      tracks: trackViews(card, settings),
      held,
      welcome: welcomeOf(card),
      lifetimeVisits: card.lifetime_visits,
      rewardsRedeemed: redeemed.count ?? 0,
      canUndo: (visits.count ?? 0) > 0,
      cardTitle: settings.cardTitle,
      lastMessage: card.last_message,
      lastMessageAt: card.last_message_at,
      inWallet: Boolean(card.wallet_added_at),
      link: cardLink(card.public_token),
      qrUrl: `/api/loyalty/qr/${card.public_token}`,
      createdAt: card.created_at,
    },
  };
}

// ---------------------------------------------------------------- messages

/**
 * Sends a message to card holders through Wallet: it becomes the pass's
 * «رسالة من كيارا» field, and Apple shows the new text on the lock screen.
 * `cardId` null means every card. Returns how many cards and devices it went
 * to. Only passes added to Wallet can show it on the lock screen; the web card
 * shows it too.
 */
export async function sendLoyaltyMessage(
  input: { body: string; cardId: string | null },
  actor: LoyaltyActor,
): Promise<{ cards: number; devices: number }> {
  const body = input.body.trim();
  if (!body) throw new LoyaltyError("EMPTY_MESSAGE", "اكتبي نص الإشعار");
  if (body.length > LOYALTY_MESSAGE_MAX) {
    throw new LoyaltyError("MESSAGE_TOO_LONG", `الإشعار حتى ${LOYALTY_MESSAGE_MAX} حرفاً`);
  }

  const supabase = getAdminSupabaseClient();
  const now = new Date().toISOString();
  let update = supabase
    .from("loyalty_cards")
    .update({ last_message: body, last_message_at: now, updated_at: now })
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (input.cardId) update = update.eq("id", input.cardId);
  const { data: cards, error } = await update.select("id, serial_number");
  if (error) throw error;
  const rows = cards ?? [];
  if (input.cardId && rows.length === 0) {
    throw new LoyaltyError("LOYALTY_CARD_NOT_FOUND", APPLY_ERRORS.LOYALTY_CARD_NOT_FOUND);
  }

  if (rows.length) {
    await supabase.from("loyalty_events").insert(
      rows.map((row) => ({
        restaurant_id: KIARA_RESTAURANT_ID,
        card_id: row.id,
        kind: "message",
        note: body,
        actor_user_id: actor.userId,
        actor_team_member_id: actor.teamMemberId,
      })),
    );
  }

  const devices = await pushWalletUpdate(rows.map((row) => row.serial_number));
  await supabase.from("loyalty_messages").insert({
    restaurant_id: KIARA_RESTAURANT_ID,
    body,
    card_id: input.cardId,
    cards_count: rows.length,
    devices_count: devices,
    sent_by: actor.teamMemberId,
    sent_by_user_id: actor.userId,
  });
  return { cards: rows.length, devices };
}

export interface LoyaltyOverview {
  cards: number;
  inWallet: number;
  rewardsReady: number;
  visits: number;
  rewardsRedeemed: number;
  recentMessages: { id: string; body: string; sentAt: string; cards: number; devices: number; toOne: boolean }[];
}

export async function getLoyaltyOverview(settings: LoyaltySettings): Promise<LoyaltyOverview> {
  const supabase = getAdminSupabaseClient();
  const [{ data: cards, error }, { data: rewards, error: rewardsError }, { data: messages }] =
    await Promise.all([
    supabase
      .from("loyalty_cards")
      .select(CARD_COLUMNS)
      .eq("restaurant_id", KIARA_RESTAURANT_ID),
    supabase
      .from("loyalty_rewards")
      .select("redeemed_at, expires_at")
      .eq("restaurant_id", KIARA_RESTAURANT_ID),
    supabase
      .from("loyalty_messages")
      .select("id, body, sent_at, cards_count, devices_count, card_id")
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .order("sent_at", { ascending: false })
      .limit(5),
  ]);
  if (error) throw error;
  if (rewardsError) throw rewardsError;
  const rows = (cards ?? []) as LoyaltyCardRow[];
  const given = (rewards ?? []).filter((row) => row.redeemed_at).length;
  const held = (rewards ?? []).filter(
    (row) => !row.redeemed_at && (!row.expires_at || Date.parse(row.expires_at) >= Date.now()),
  ).length;
  return {
    cards: rows.length,
    inWallet: rows.filter((row) => row.wallet_added_at).length,
    rewardsReady:
      held + rows.flatMap((row) => trackViews(row, settings)).filter((track) => track.ready).length,
    visits: rows.reduce((sum, row) => sum + row.lifetime_visits, 0),
    rewardsRedeemed: given,
    recentMessages: (messages ?? []).map((row) => ({
      id: row.id,
      body: row.body,
      sentAt: row.sent_at,
      cards: row.cards_count,
      devices: row.devices_count,
      toOne: Boolean(row.card_id),
    })),
  };
}

