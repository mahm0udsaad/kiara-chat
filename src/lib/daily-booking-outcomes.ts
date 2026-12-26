import type { DailySummaryChat } from "@/lib/daily-chat-summary";

export const BOOKING_REASON_LABELS = {
  availability: "الوقت أو الخدمة غير متاحين",
  specialist: "الأخصائية المطلوبة غير متاحة",
  price: "السعر",
  payment: "طريقة الدفع أو رابط الدفع",
  location: "الموقع أو نطاق التغطية",
  postponed: "تأجيل أو تراجع العميلة",
  no_reply: "لم ترد العميلة",
  team_follow_up: "متابعة من الفريق لم تكتمل",
  no_new_booking: "استفسار أو متابعة حجز سابق",
} as const;

export type BookingReason = keyof typeof BOOKING_REASON_LABELS;
export type BookingFinding = BookingReason | "pending";

export type DailyBookingOutcomes = {
  contacted: number;
  booked: number;
  notBooked: number;
  pending: DailySummaryChat[];
  unknown: DailySummaryChat[];
  reasons: { label: string; chats: DailySummaryChat[] }[];
};

export type BookingContact = {
  chat: DailySummaryChat;
  firstInboundAt: number;
  outcome: "booked" | "no_reply" | "not_booked" | null;
  requestPending: boolean;
};

export type RekazBookingMatch = {
  bookedAt: number;
  state: "booked" | "pending" | "cancelled";
};

export function summarizeBookingOutcomes(
  contacts: ReadonlyMap<string, BookingContact>,
  bookings: ReadonlyMap<string, RekazBookingMatch[]>,
  cutoff: number,
  findings: ReadonlyMap<string, BookingFinding>,
): DailyBookingOutcomes {
  const report: DailyBookingOutcomes = {
    contacted: contacts.size,
    booked: 0,
    notBooked: 0,
    pending: [],
    unknown: [],
    reasons: [],
  };
  const groups = new Map<string, DailySummaryChat[]>();

  for (const [phone, contact] of contacts) {
    const matching = (bookings.get(phone) ?? []).filter(
      (booking) => booking.bookedAt >= contact.firstInboundAt && booking.bookedAt <= cutoff,
    );
    if (matching.some((booking) => booking.state === "booked")) {
      report.booked += 1;
      continue;
    }

    const finding = findings.get(contact.chat.conversationId);
    if (
      matching.some((booking) => booking.state === "pending") ||
      (!contact.outcome && (contact.requestPending || finding === "pending"))
    ) {
      report.pending.push(contact.chat);
      continue;
    }

    report.notBooked += 1;
    let label: string | undefined;
    if (matching.some((booking) => booking.state === "cancelled")) {
      label = "حجز أُلغي أو أُزيل من ركاز";
    } else if (contact.outcome === "no_reply") {
      label = BOOKING_REASON_LABELS.no_reply;
    } else if (contact.outcome !== "booked" && finding && finding !== "pending") {
      label = BOOKING_REASON_LABELS[finding];
    }

    if (label) {
      const chats = groups.get(label) ?? [];
      chats.push(contact.chat);
      groups.set(label, chats);
    } else {
      report.unknown.push(contact.chat);
    }
  }

  report.reasons = [...groups].map(([label, chats]) => ({ label, chats })).sort((a, b) => b.chats.length - a.chats.length);
  return report;
}
