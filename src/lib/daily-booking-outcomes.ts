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

export type BookingFollowUp = { waitingFor: string; nextAction: string };

export type AnalyzedBookingChat = DailySummaryChat & { evidence?: string; followUp?: BookingFollowUp };

export type BookingFindingDetail = {
  kind: BookingFinding;
  evidence: string;
  followUp?: BookingFollowUp;
};

const FOLLOW_UP_BY_STAGE = {
  collecting_details: {
    waitingFor: "المحادثة في مرحلة استلام بيانات الحجز. البيانات الناقصة غير محددة.",
    nextAction: "راجعي البيانات المرسلة واطلبي منها فقط ما يلزم لإكمال الحجز.",
  },
  awaiting_confirmation: {
    waitingFor: "المحادثة في مرحلة انتظار تأكيد الحجز. جهة التأكيد غير محددة.",
    nextAction: "راجعي آخر اتفاق وحددي هل التأكيد مطلوب من العميلة أم من الفريق، ثم تابعي مع الطرف المعني.",
  },
} as const;

export type DailyBookingOutcomes = {
  teamFunnel?: true;
  contacted: number;
  booked: number;
  notBooked: number;
  pending: AnalyzedBookingChat[];
  unknown: AnalyzedBookingChat[];
  reasons: { label: string; chats: AnalyzedBookingChat[] }[];
};

export type BookingContact = {
  chat: DailySummaryChat;
  phone: string;
  firstInboundAt: number;
  outcome: "booked" | "no_reply" | "not_booked" | null;
  requestPending: boolean;
  pendingStage?: keyof typeof FOLLOW_UP_BY_STAGE;
};

export type RekazBookingMatch = {
  bookedAt: number;
  state: "booked" | "pending" | "cancelled";
};

export function summarizeBookingOutcomes(
  contacts: ReadonlyMap<string, BookingContact>,
  bookings: ReadonlyMap<string, RekazBookingMatch[]>,
  cutoff: number,
  findings: ReadonlyMap<string, BookingFindingDetail>,
): DailyBookingOutcomes {
  const report: DailyBookingOutcomes = {
    teamFunnel: true,
    contacted: contacts.size,
    booked: 0,
    notBooked: 0,
    pending: [],
    unknown: [],
    reasons: [],
  };
  const groups = new Map<string, AnalyzedBookingChat[]>();

  for (const contact of contacts.values()) {
    if (contact.outcome === "booked") {
      report.booked += 1;
      continue;
    }
    report.notBooked += 1;

    const matching = (bookings.get(contact.phone) ?? []).filter(
      (booking) => booking.bookedAt >= contact.firstInboundAt && booking.bookedAt <= cutoff,
    );
    const finding = findings.get(contact.chat.conversationId);
    const chat = { ...contact.chat, ...(finding ? { evidence: finding.evidence } : {}) };
    let label: string | undefined;
    if (matching.some((booking) => booking.state === "booked")) {
      label = "يوجد حجز مطابق في ركاز ويحتاج تحديث نتيجة المحادثة";
    } else if (contact.outcome === "no_reply") {
      label = BOOKING_REASON_LABELS.no_reply;
    } else if (
      matching.some((booking) => booking.state === "pending") ||
      (!contact.outcome && (contact.requestPending || finding?.kind === "pending"))
    ) {
      const rekazPending = matching.some((booking) => booking.state === "pending");
      const followUp = finding?.followUp ?? (rekazPending ? {
        waitingFor: "الحجز مسجّل في ركاز بحالة معلّقة. سبب التعليق غير ظاهر.",
        nextAction: "افتحي الحجز في ركاز وتحققي من الخطوة المتبقية قبل تأكيد الموعد للعميلة.",
      } : contact.pendingStage ? FOLLOW_UP_BY_STAGE[contact.pendingStage] : {
        waitingFor: "طلب الحجز مفتوح. الخطوة المتبقية غير واضحة في المحادثة.",
        nextAction: "راجعي آخر رسالة وطلب الحجز وحددي ما يلزم لإكماله قبل المتابعة مع العميلة.",
      });
      report.pending.push({ ...chat, followUp });
      continue;
    } else if (matching.some((booking) => booking.state === "cancelled")) {
      label = "حجز أُلغي أو أُزيل من ركاز";
    } else if (finding && finding.kind !== "pending") {
      label = BOOKING_REASON_LABELS[finding.kind];
    }

    if (label) {
      const chats = groups.get(label) ?? [];
      chats.push(chat);
      groups.set(label, chats);
    } else {
      report.unknown.push(contact.chat);
    }
  }

  report.reasons = [...groups].map(([label, chats]) => ({ label, chats })).sort((a, b) => b.chats.length - a.chats.length);
  return report;
}
