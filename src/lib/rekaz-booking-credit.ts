/**
 * Credit a Rekaz booking to the employee who entered it.
 *
 * Rekaz stamps every reservation with the name of whoever created it — the
 * same list of women who work the inbox — so a booking can be matched back to
 * a team member and set beside the chats she handled. That turns the customer
 * service report from "how busy was she" into "what came of it".
 *
 * Pure on purpose: the report fetches the rows, this decides who gets the
 * credit, and both halves stay testable without a database.
 */

import { normalizePhone } from "@/lib/phone";

/**
 * Rekaz names carry decoration the roster does not: "وفاء💞", and a "مــرام"
 * padded with tatweel. Strip both, fold the whitespace, and the two lists line
 * up — every distinct name seen in a month of production matched a roster row
 * this way.
 *
 * Spelling is folded the way Arabic is actually typed: a final ة and ه, the
 * hamza forms of alif, final ى and ي, and vowel marks are one letter each. Rekaz
 * files رحمة and نسمة as «رحمه» and «نسمه»; without folding, neither was ever
 * credited for a booking (90 of them in their first two weeks).
 *
 * Matching stays exact after normalization, never fuzzy or by prefix. Two women
 * on the roster can share a stem, and crediting one for the other's work is
 * worse than crediting nobody.
 *
 * It also cannot merge two roster rows that belong to one woman — مرام and
 * مرامي are the same employee under two sign-ins, so her bookings land on
 * whichever row Rekaz names and her chats on whichever row she is signed in
 * with. That is a roster duplicate to settle in the team list, not something
 * name matching can guess at.
 */
export function normalizeStaffName(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/ـ/g, "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Names Rekaz files a woman under that differ from her roster name by more
 * than spelling, as `Rekaz name → roster name`. Listed by hand because matching
 * is exact: سعاد's Rekaz account became «سعاد القرني» between 2026-12-18 and
 * 2026-12-20, and her bookings stopped counting that day. Bookings made before
 * the change keep the old name, so both have to land on her.
 */
const REKAZ_NAME_ALIASES = new Map(
  [["سعاد القرني", "سعاد"]].map(([rekazName, rosterName]) => [
    normalizeStaffName(rekazName),
    normalizeStaffName(rosterName),
  ]),
);

/** Whether a Rekaz creator name is this one employee, aliases included. */
export function isRekazNameOf(
  createdBy: string | null | undefined,
  rosterName: string | null | undefined,
): boolean {
  const creator = normalizeStaffName(createdBy);
  const roster = normalizeStaffName(rosterName);
  if (!creator || !roster) return false;
  return creator === roster || REKAZ_NAME_ALIASES.get(creator) === roster;
}

export interface RekazBookingRow {
  /** The reservation payload as Rekaz returned it. */
  payload: {
    createdBy?: string | null;
    customerPhone?: string | null;
    bookedAt?: string | null;
    amount?: number | string | null;
    status?: string | null;
    order?: {
      id?: string | null;
      total?: number | string | null;
      refunded?: number | string | null;
    } | null;
  } | null;
  customer_phone?: string | null;
  first_seen_at?: string | null;
  removed_at?: string | null;
}

export interface RekazBookingCredit {
  /**
   * Bookings she entered into Rekaz in the period — one per Rekaz order, not
   * per service on it. Rekaz keeps a reservation row for every service, so a
   * customer booking four services read as four bookings: وفاء's 11 bookings
   * on 2026-10-20 showed as 22, against the team's own count of 11.
   */
  bookings: number;
  /** Of those, the ones for a customer she had replied to herself. */
  bookingsFromHerChats: number;
  /**
   * What her bookings sold for: each order's total less refunds, the figure
   * Rekaz's sales report shows. Cancelled and removed reservations excluded.
   */
  bookedRevenue: number;
  /** Typical gap between her first reply and the booking, in hours. */
  medianHoursToBooking: number | null;
}

export const EMPTY_REKAZ_CREDIT: RekazBookingCredit = {
  bookings: 0,
  bookingsFromHerChats: 0,
  bookedRevenue: 0,
  medianHoursToBooking: null,
};

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

const isLive = (row: RekazBookingRow) =>
  !row.removed_at && row.payload?.status !== "Cancelled";

const lineAmount = (row: RekazBookingRow) => Number(row.payload?.amount ?? 0) || 0;

/**
 * The value each live reservation brought in, as its share of its order.
 *
 * A reservation's own `amount` is the service line before VAT and fees, so
 * summing lines left every employee short of Rekaz's sales report — 24k of
 * 144k SAR over September. The order total (less refunds) is what the customer
 * actually paid; it is split over the order's live reservations by line
 * amount, evenly when every line is zero, so an order is never counted twice
 * and an order two employees shared still divides between them.
 *
 * Rows without order data (older payloads, or a zero-total order carrying
 * priced lines) keep their line amount rather than dropping to nothing.
 */
function reservationValues(rows: RekazBookingRow[]): Map<RekazBookingRow, number> {
  const orders = new Map<string, RekazBookingRow[]>();
  const values = new Map<RekazBookingRow, number>();
  for (const row of rows) {
    if (!isLive(row)) continue;
    const orderId = row.payload?.order?.id;
    if (!orderId) {
      values.set(row, lineAmount(row));
      continue;
    }
    const list = orders.get(orderId) ?? [];
    list.push(row);
    orders.set(orderId, list);
  }

  for (const list of orders.values()) {
    const order = list[0].payload?.order;
    const total = Number(order?.total ?? 0) || 0;
    const lines = list.reduce((sum, row) => sum + lineAmount(row), 0);
    if (total <= 0 && lines > 0) {
      for (const row of list) values.set(row, lineAmount(row));
      continue;
    }
    const net = Math.max(0, total - (Number(order?.refunded ?? 0) || 0));
    for (const row of list) {
      values.set(row, lines > 0 ? (net * lineAmount(row)) / lines : net / list.length);
    }
  }
  return values;
}

export function creditRekazBookings(input: {
  reservations: RekazBookingRow[];
  /** Roster names, keyed by team member id. */
  namesByMemberId: Map<string, string | null>;
  /**
   * When each employee first replied to a customer, keyed
   * `<teamMemberId>:<normalized phone>`. Built from the same message rows the
   * rest of the report counts, so a chat outside the selected window is not
   * silently credited.
   */
  firstReplyAt: Map<string, string>;
  /** Only bookings made inside the reporting window are counted. */
  fromMs: number;
  toMs: number;
}): Map<string, RekazBookingCredit> {
  const memberByName = new Map<string, string>();
  for (const [memberId, name] of input.namesByMemberId) {
    const key = normalizeStaffName(name);
    // A duplicate roster name cannot be resolved, so credit neither: the
    // report would otherwise hand one woman all of another's bookings.
    if (!key) continue;
    if (memberByName.has(key)) memberByName.set(key, "");
    else memberByName.set(key, memberId);
  }

  const credits = new Map<string, RekazBookingCredit>();
  const lags = new Map<string, number[]>();
  const values = reservationValues(input.reservations);
  // Orders already counted for each employee, and which of those came from
  // her chats. A row with no order id stands as its own booking.
  const countedOrders = new Map<string, Set<string | RekazBookingRow>>();
  const fromHerChats = new Map<string, Set<string | RekazBookingRow>>();

  for (const row of input.reservations) {
    const payload = row.payload;
    // An empty `createdBy` is Rekaz's own marker for a booking the customer
    // made herself on the website. Nobody on staff earns it.
    // A roster row carrying the name itself always wins over an alias.
    const creator = normalizeStaffName(payload?.createdBy);
    const memberId = memberByName.get(
      memberByName.has(creator) ? creator : (REKAZ_NAME_ALIASES.get(creator) ?? creator),
    );
    if (!memberId) continue;

    const bookedAt = Date.parse(payload?.bookedAt ?? row.first_seen_at ?? "");
    if (!Number.isFinite(bookedAt) || bookedAt < input.fromMs || bookedAt > input.toMs) {
      continue;
    }

    const credit = credits.get(memberId) ?? { ...EMPTY_REKAZ_CREDIT };
    credits.set(memberId, credit);
    const orderKey = payload?.order?.id ?? row;
    const counted = countedOrders.get(memberId) ?? new Set();
    countedOrders.set(memberId, counted);
    if (!counted.has(orderKey)) {
      counted.add(orderKey);
      credit.bookings += 1;
    }

    // A cancelled or withdrawn reservation still shows the work she did, so it
    // keeps its place in the count — but it never became money.
    credit.bookedRevenue += values.get(row) ?? 0;

    const phone = normalizePhone(
      String(payload?.customerPhone ?? row.customer_phone ?? ""),
    );
    const repliedAt = phone
      ? Date.parse(input.firstReplyAt.get(`${memberId}:${phone}`) ?? "")
      : NaN;
    const herChats = fromHerChats.get(memberId) ?? new Set();
    fromHerChats.set(memberId, herChats);
    if (Number.isFinite(repliedAt) && !herChats.has(orderKey)) {
      herChats.add(orderKey);
      credit.bookingsFromHerChats += 1;
      // Only forward gaps describe a chat that led to a booking. A booking
      // entered before she ever wrote is a walk-in or a phone call she is
      // still credited for, but it says nothing about her reply speed.
      if (bookedAt >= repliedAt) {
        const list = lags.get(memberId) ?? [];
        list.push((bookedAt - repliedAt) / 3_600_000);
        lags.set(memberId, list);
      }
    }
  }

  for (const [memberId, values] of lags) {
    const credit = credits.get(memberId);
    if (!credit) continue;
    const value = median(values);
    credit.medianHoursToBooking = value === null ? null : Math.round(value * 10) / 10;
  }
  for (const credit of credits.values()) {
    credit.bookedRevenue = Math.round(credit.bookedRevenue);
  }
  return credits;
}
