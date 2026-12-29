/**
 * What the loyalty card says, and the shapes both apps read it from. Pure: no
 * imports, safe anywhere.
 *
 * `apps/mobile/lib/loyalty-text.ts` is an exact copy (the two apps do not
 * share a bundle); `tests/loyalty-text.test.mjs` fails when they differ.
 */

export type LoyaltyTrack = "services" | "massage";

export interface LoyaltyProgramView {
  cardTitle: string;
  terms: string;
  welcome: { percent: number; days: number } | null;
  tracks: { key: LoyaltyTrack; required: number; rewardText: string; rewardDays: number }[];
}

export interface LoyaltyTrackView {
  key: LoyaltyTrack;
  title: string;
  stamps: number;
  required: number;
  left: number;
  /** Full: she can claim, or staff can give the reward straight away. */
  ready: boolean;
  /** Last moment to use a full row; null when there is no limit. */
  readyUntil: string | null;
  rewardText: string;
}

export interface LoyaltyHeldReward {
  id: string;
  track: LoyaltyTrack;
  rewardText: string;
  until: string | null;
}

export interface LoyaltyCardView {
  id: string;
  customerPhone: string;
  customerName: string | null;
  tracks: LoyaltyTrackView[];
  /** Claimed by the customer, not given to her yet. */
  held: LoyaltyHeldReward[];
  /** Her welcome discount while it lasts. */
  welcome: { percent: number; until: string } | null;
  lifetimeVisits: number;
  rewardsRedeemed: number;
  /** A recorded visit can still be undone. */
  canUndo: boolean;
  cardTitle: string;
  lastMessage: string | null;
  lastMessageAt: string | null;
  /** At least one phone added the pass to Apple Wallet. */
  inWallet: boolean;
  /** The customer's personal link — anyone with it sees this card. */
  link: string;
  /** Same-origin path to a PNG QR of `link`. */
  qrUrl: string;
  createdAt: string;
}

/** A Rekaz booking of hers that has not been turned into stamps yet. */
export interface LoyaltyBooking {
  id: string;
  service: string;
  at: string;
  quantity: number;
  paid: boolean;
  track: LoyaltyTrack;
  /** Ticked to begin with: paid, not free, and not an add-on. */
  suggested: boolean;
}

export interface LoyaltyPanelData {
  enabled: boolean;
  program: LoyaltyProgramView;
  walletReady: boolean;
  card: LoyaltyCardView | null;
  bookings: LoyaltyBooking[];
  events: { id: string; label: string; createdAt: string; actorName: string | null }[];
}

/** Lock-screen notices are cut off past this, so the composers stop here. */
export const LOYALTY_MESSAGE_MAX = 150;
/** Longest text of an invite or chat update, leaving room for the link. */
export const LOYALTY_CHAT_TEXT_MAX = 850;
/** Most services one visit can add, per row. */
export const LOYALTY_VISIT_MAX = 20;

/** The button under the message (WhatsApp allows 20 characters). */
export const LOYALTY_BUTTON_INVITE = "إضافة البطاقة";
export const LOYALTY_BUTTON_UPDATE = "فتح بطاقتي";

export const TRACK_TITLE: Record<LoyaltyTrack, string> = {
  services: "الخدمات",
  massage: "المساج",
};

// "ar-EG" for Arabic digits with the Gregorian calendar; "ar-SA" prints Hijri.
export const arNumber = (n: number) => n.toLocaleString("ar-EG");
export function arDate(iso: string): string {
  return new Intl.DateTimeFormat("ar-EG", {
    timeZone: "Asia/Riyadh",
    day: "numeric",
    month: "long",
  }).format(new Date(iso));
}

/** «٣ خدمات», «جلستي مساج»: the counted noun, after a preposition or verb. */
export function trackCount(track: LoyaltyTrack, n: number): string {
  if (track === "massage") {
    if (n === 1) return "جلسة مساج";
    if (n === 2) return "جلستي مساج";
    return `${arNumber(n)} ${n <= 10 ? "جلسات" : "جلسة"} مساج`;
  }
  if (n === 1) return "خدمة واحدة";
  if (n === 2) return "خدمتين";
  return `${arNumber(n)} ${n <= 10 ? "خدمات" : "خدمة"}`;
}

const daysLabel = (n: number) =>
  n === 1 ? "يوم واحد" : n === 2 ? "يومين" : `${arNumber(n)} ${n <= 10 ? "أيام" : "يوماً"}`;

/**
 * The offers, one line each. With her card, the welcome line carries her own
 * end date, and disappears once it has passed.
 */
export function programLines(
  program: LoyaltyProgramView,
  card?: Pick<LoyaltyCardView, "welcome"> | null,
): string[] {
  const lines: string[] = [];
  if (card) {
    if (card.welcome) {
      lines.push(`خصم ${arNumber(card.welcome.percent)}٪ حتى ${arDate(card.welcome.until)}`);
    }
  } else if (program.welcome) {
    lines.push(`خصم ${arNumber(program.welcome.percent)}٪ لمدة ${daysLabel(program.welcome.days)} من التسجيل`);
  }
  for (const track of program.tracks) {
    const limit = track.rewardDays > 0 ? ` (تُستخدم خلال ${daysLabel(track.rewardDays)})` : "";
    lines.push(`بعد ${trackCount(track.key, track.required)}: ${track.rewardText} مجاناً${limit}`);
  }
  return lines;
}

// ------------------------------------------------------------------ wording
// Starting text for what the customer receives. Staff see each one, editable,
// before it goes out (AGENTS.md: true confirmation).

export function inviteText(
  name: string | null,
  program: LoyaltyProgramView,
  card: Pick<LoyaltyCardView, "welcome">,
): string {
  return [
    name?.trim() ? `أهلاً ${name.trim()} 🌿` : "أهلاً بك 🌿",
    "بطاقة ولاء كيارا سبا جاهزة لك:",
    ...programLines(program, card).map((line) => `• ${line}`),
    "",
    "اضغطي بالأسفل ثم «إضافة» لتُحفظ في محفظة جوالك 👇",
  ].join("\n");
}

/** The notice for a visit about to add these stamps to the card. */
export function visitNotice(
  card: Pick<LoyaltyCardView, "tracks">,
  added: Record<LoyaltyTrack, number>,
): string {
  const parts: string[] = [];
  let full = false;
  for (const track of card.tracks) {
    if (added[track.key] < 1) continue;
    const after = track.stamps + added[track.key];
    if (after >= track.required) {
      full = true;
      parts.push(`اكتملت أختام ${track.title} 🎉 ${track.rewardText} مجاناً`);
    } else {
      parts.push(`${track.title}: ${arNumber(after)} من ${arNumber(track.required)}`);
    }
  }
  return full
    ? `${parts.join("، ")}. افتحي بطاقتك للحصول على المكافأة`
    : `أُضيفت زيارتك إلى بطاقتك 🌿 ${parts.join("، ")}`;
}

/** The notice when staff hand the reward over. */
export function rewardGivenNotice(rewardText: string): string {
  return `استمتعي بمكافأتك: ${rewardText} 🎁 شكراً لأنك من عميلات كيارا`;
}

/** Shown on the card right after she claims; nobody sends it, so it is fixed. */
export function rewardClaimedNotice(rewardText: string, until: string | null): string {
  return `مكافأتك محجوزة لك: ${rewardText} 🎁${until ? ` حتى ${arDate(until)}` : ""}`;
}

/** Where a row of stamps stands, in one line. */
export function trackLine(track: LoyaltyTrackView): string {
  if (track.ready) {
    return `مكافأتك جاهزة: ${track.rewardText}${track.readyUntil ? ` حتى ${arDate(track.readyUntil)}` : ""}`;
  }
  return `باقي ${trackCount(track.key, track.left)} على ${track.rewardText} مجاناً`;
}

// ------------------------------------------------------------- Rekaz lines

/** Rekaz writes «مسـاج» with stretched letters, so those are dropped first. */
const plain = (service: string) => service.replace(/\u0640/g, "");

export function bookingTrack(service: string): LoyaltyTrack {
  return /مساج|massage/i.test(plain(service)) ? "massage" : "services";
}

/** Extras sold on top of a service («إضافة لون», «مشروب»), not a service. */
export function isAddOn(service: string): boolean {
  return /^[\s-]*(إضاف|اضاف|مشروب|رسوم|توصيل)/.test(plain(service));
}

/** What the ticked bookings add to each row. */
export function bookingTotals(
  bookings: LoyaltyBooking[],
  picked: ReadonlySet<string>,
): Record<LoyaltyTrack, number> {
  const totals = { services: 0, massage: 0 };
  for (const booking of bookings) {
    if (picked.has(booking.id)) totals[booking.track] += booking.quantity;
  }
  return {
    services: Math.min(totals.services, LOYALTY_VISIT_MAX),
    massage: Math.min(totals.massage, LOYALTY_VISIT_MAX),
  };
}
