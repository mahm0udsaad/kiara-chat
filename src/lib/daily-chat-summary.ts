/**
 * The owner's AI read of one day's WhatsApp chats: what customers wrote
 * about, what sits under each label, who is still waiting, and what needs
 * her today.
 *
 * Same split as the employee review: every number (chats, messages, who is
 * waiting, how many chats carry each label) is counted here and never asked
 * of the model. The model reads the chats — each titled with its labels and
 * the employee on it — and writes the narrative. Every chat it points at is
 * cited by a short ref that maps back to a real conversation, so the owner
 * can open it; a ref the model made up is dropped.
 */
import { generateObject, jsonSchema } from "ai";
import type { JSONSchema7 } from "@ai-sdk/provider";

import { googleAI, isBotConfigured } from "@/lib/bot/knowledge";
import { sheetConflicts, sheetOutcome } from "@/lib/contact-report-outcome";
import { bookingRequestOf, isGroupConversation } from "@/lib/conversation-meta";
import { type AnalysisMessage, type Speaker, speakerOf } from "@/lib/customer-service-analysis-facts";
import {
  BOOKING_REASON_LABELS,
  type BookingContact,
  type BookingFinding,
  type BookingFindingDetail,
  type DailyBookingOutcomes,
  type RekazBookingMatch,
  summarizeBookingOutcomes,
} from "@/lib/daily-booking-outcomes";
import { OPERATIONS_TIME_ZONE } from "@/lib/operations-report";
import { canonicalPhone, normalizePhone } from "@/lib/phone";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import type { LabelColor } from "@/lib/types";

const MODEL = process.env.KIARA_BOT_MODEL || "gemini-3.6-flash";
const PAGE_SIZE = 1_000;
const MAX_PAGES = 10;
const ID_BATCH = 150;
/** Chats the model reads; the rest still count in the numbers. */
const MAX_CONVERSATIONS = 80;
const MAX_MESSAGES_PER_CONVERSATION = 30;
const MAX_MESSAGE_CHARS = 240;
const MAX_TRANSCRIPT_CHARS = 90_000;
const MODEL_TIMEOUT_MS = 80_000;
const EXCLUDED_CONVERSATION_NAMES = new Set(["بوت ركاز"]);

export class DailySummaryInputError extends Error {}

export type DailySummaryChat = { conversationId: string; customerName: string | null };

export type DailyChatSummary = {
  /** The Riyadh calendar day summarised, YYYY-MM-DD. */
  day: string;
  /** Absent from older runs; null when Rekaz matching could not run. */
  bookingOutcomes?: DailyBookingOutcomes | null;
  /** Messages up to this moment were read. */
  coveredUntil: string;
  headline: string;
  overview: string;
  sentiment: "positive" | "mixed" | "negative";
  topics: { title: string; summary: string; chats: DailySummaryChat[] }[];
  /** One entry per label on today's chats; count and chats are counted, summary is the model's. */
  labels: {
    id: string;
    name: string;
    color: LabelColor;
    count: number;
    addedToday: number;
    summary: string;
    chats: DailySummaryChat[];
  }[];
  unlabelled: { count: number; summary: string };
  attention: {
    severity: "high" | "medium" | "low";
    reason: string;
    suggestedAction: string;
    chat: DailySummaryChat;
  }[];
  opportunities: { note: string; chat: DailySummaryChat }[];
  teamNote: string;
  facts: {
    chats: number;
    newCustomers: number;
    customerMessages: number;
    staffReplies: number;
    automatedReplies: number;
    /** Last word in the chat is the customer's and no person has answered it yet. */
    waitingNow: (DailySummaryChat & { waitingSince: string })[];
    chatsRead: number;
  };
  /** The model failed or ran out of time; only the counted numbers are real. */
  aiUnavailable?: boolean;
};

type ModelOutput = {
  headline: string;
  overview: string;
  sentiment: DailyChatSummary["sentiment"];
  topics: { title: string; summary: string; refs: string[] }[];
  labelInsights: { label: string; summary: string }[];
  unlabelledInsight: string;
  attention: { ref: string; severity: "high" | "medium" | "low"; reason: string; suggestedAction: string }[];
  opportunities: { ref: string; note: string }[];
  teamNote: string;
  bookingFindings: { ref: string; kind: BookingFinding; evidence: string; waitingFor?: string; nextAction?: string }[];
};

const SCHEMA: JSONSchema7 = {
  type: "object",
  additionalProperties: false,
  required: [
    "headline",
    "overview",
    "sentiment",
    "topics",
    "labelInsights",
    "unlabelledInsight",
    "attention",
    "opportunities",
    "teamNote",
    "bookingFindings",
  ],
  properties: {
    headline: { type: "string", description: "جملة واحدة تلخص اليوم للمالكة." },
    overview: {
      type: "string",
      description: "ثلاث إلى خمس جمل: ما الذي شغل العميلات اليوم، وما الذي سار جيدًا، وما الذي يحتاج انتباهها.",
    },
    sentiment: {
      type: "string",
      enum: ["positive", "mixed", "negative"],
      description: "المزاج العام للعميلات اليوم.",
    },
    topics: {
      type: "array",
      description: "حتى ٦ مواضيع تكررت في المحادثات، الأكثر أولًا (حجوزات، أسعار، مواعيد، شكاوى، عروض…).",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "summary", "refs"],
        properties: {
          title: { type: "string", description: "عنوان قصير من كلمتين إلى أربع." },
          summary: { type: "string", description: "جملة أو جملتان عمّا قالته العميلات وكيف رد الفريق." },
          refs: {
            type: "array",
            items: { type: "string" },
            description: "رموز كل المحادثات التي تناولت هذا الموضوع، مثل م3.",
          },
        },
      },
    },
    labelInsights: {
      type: "array",
      description: "لكل تصنيف في قائمة التصنيفات: ماذا يحدث في محادثاته اليوم وهل يحتاج شيئًا. اكتبي اسم التصنيف كما ورد حرفيًا.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "summary"],
        properties: {
          label: { type: "string" },
          summary: { type: "string", description: "جملة أو جملتان." },
        },
      },
    },
    unlabelledInsight: {
      type: "string",
      description: "جملة عن المحادثات التي بلا تصنيف: ما طبيعتها، وهل بعضها يستحق تصنيفًا. فارغ إن لم توجد.",
    },
    attention: {
      type: "array",
      description: "حتى ٨ محادثات تحتاج المالكة أو الفريق اليوم (عميلة غاضبة، شكوى، سؤال بلا جواب، وعد لم يُنفذ، معلومة خاطئة)، الأخطر أولًا.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ref", "severity", "reason", "suggestedAction"],
        properties: {
          ref: { type: "string" },
          severity: { type: "string", enum: ["high", "medium", "low"] },
          reason: { type: "string", description: "ما المشكلة، بإيجاز." },
          suggestedAction: { type: "string", description: "ما يجب فعله الآن." },
        },
      },
    },
    opportunities: {
      type: "array",
      description: "حتى ٦ عميلات أبدين اهتمامًا بالحجز ولم يحجزن بعد أو يستحققن متابعة.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ref", "note"],
        properties: {
          ref: { type: "string" },
          note: { type: "string", description: "ماذا تريد العميلة وما الخطوة التالية." },
        },
      },
    },
    teamNote: {
      type: "string",
      description: "جملة أو جملتان عن تعامل الفريق اليوم: سرعة الرد، والمحادثات التي بقيت بلا رد.",
    },
    bookingFindings: {
      type: "array",
      description: "نتائج متابعة الحجز للمحادثات المحددة فقط. نتيجة واحدة لكل رمز، أو اتركيه إن لم يوجد دليل واضح.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ref", "kind", "evidence", "waitingFor", "nextAction"],
        properties: {
          ref: { type: "string" },
          kind: { type: "string", enum: ["pending", ...Object.keys(BOOKING_REASON_LABELS)] },
          evidence: { type: "string", description: "اقتباس حرفي متصل من نص رسالة في المحادثة يثبت النتيجة." },
          waitingFor: { type: "string", description: "للطلب المعلّق: اذكري الخطوة المحددة المطلوبة الآن ومَن عليه القيام بها، إن كانت واضحة. فارغ إن لم تُعرف." },
          nextAction: { type: "string", description: "للطلب المعلّق: إجراء واحد محدد وعملي على الفريق القيام به. فارغ إن لم تدعمه المحادثة." },
        },
      },
    },
  },
};

const SYSTEM_PROMPT = [
  "أنتِ مساعدة مالكة كيارا سبا (صالون نسائي في السعودية) وتكتبين لها ملخص محادثات واتساب لليوم.",
  "الهدف أن تفهم المالكة في دقيقة ما يحدث اليوم: عمّاذا تسأل العميلات، ما الذي تحت كل تصنيف، ومن يحتاج متابعة الآن.",
  "كل محادثة لها رمز مثل م3، وعنوانها يذكر اسم العميلة وتصنيفاتها الحالية والموظفة المسؤولة. استشهدي بالرموز فقط كما وردت.",
  "الأرقام في قسم الحقائق محسوبة بدقة من النظام؛ اعتمدي عليها ولا تخترعي أرقامًا غيرها.",
  "رسائل «البوت» و«رسالة آلية» ليست ردًا من شخص. الرسائل بين أقواس مثل [audio] أو [image] لا تعرفين محتواها فلا تفترضيه.",
  "لا تختلقي وقائع. اكتبي بالعربية الموجزة، كل حقل جملة أو جملتان، وخاطبي المالكة بصيغة المؤنث.",
].join(" ");

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: OPERATIONS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const riyadhDay = (date: Date = new Date()) => dayFormat.format(date);

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: OPERATIONS_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function validateSummaryDay(raw: string | null | undefined): string {
  const today = riyadhDay();
  const day = (raw ?? "").trim() || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00+03:00`))) {
    throw new DailySummaryInputError("تاريخ غير صالح");
  }
  if (day > today) throw new DailySummaryInputError("لا يمكن تلخيص يوم لم يأتِ بعد");
  return day;
}

async function pagedRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
) {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, error } = await build(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return rows;
}

function chunks<T>(items: T[], size: number) {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

// No employee is "her" here: every person on the team reads as a colleague.
const speaker = (row: AnalysisMessage): Speaker => speakerOf(row, "");
const isHuman = (s: Speaker) => s === "her" || s === "colleague";

/**
 * Who is still waiting: the customer wrote after the last reply a person
 * sent (a bot or template answer does not count). Pure, for tests.
 */
export function waitingSinceOf(messages: AnalysisMessage[]): string | null {
  let pendingSince: string | null = null;
  for (const row of messages) {
    const s = speaker(row);
    if (s === "customer") {
      pendingSince ??= row.created_at;
    } else if (isHuman(s)) {
      pendingSince = null;
    }
  }
  return pendingSince;
}

/** Keep only refs that name a chat the model was shown, once each, in order. */
export function resolveRefs(refs: string[], known: Map<string, string>): string[] {
  const out: string[] = [];
  for (const raw of refs) {
    const id = known.get(raw.trim().replace(/^#/, ""));
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

type ConversationRow = {
  id: string;
  customer_name: string | null;
  customer_phone: string | null;
  started_at: string | null;
  assigned_to: string | null;
  metadata: Record<string, unknown> | null;
};
type LabelRow = { id: string; name: string; color: LabelColor };
type AssignmentRow = { conversation_id: string; label_id: string; assigned_at: string | null };

async function loadBookingMatches(
  admin: ReturnType<typeof getAdminSupabaseClient>,
  conversations: ReadonlyMap<string, ConversationRow>,
  byConversation: ReadonlyMap<string, AnalysisMessage[]>,
  rangeStart: string,
  cutoff: number,
) {
  const roster = await Promise.all(
    (["specialists", "drivers"] as const).map((table) =>
      admin.from(table).select("phone").eq("restaurant_id", KIARA_RESTAURANT_ID),
    ),
  );
  const staff = new Set<string>();
  for (const { data, error } of roster) {
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      if (row.phone) staff.add(normalizePhone(row.phone));
    }
  }

  const contacts = new Map<string, BookingContact>();
  const phoneVariants = new Set<string>();
  for (const [id, messages] of byConversation) {
    const conversation = conversations.get(id)!;
    if (EXCLUDED_CONVERSATION_NAMES.has(conversation.customer_name?.trim() ?? "")) continue;
    const rawPhone = conversation.customer_phone ?? "";
    const phone = normalizePhone(rawPhone);
    if (phone && staff.has(phone)) continue;
    const incoming = messages.filter((row) => speaker(row) === "customer");
    if (!incoming.length) continue;

    const firstInboundAt = Date.parse(incoming[0].created_at);
    const requestAt = Date.parse(bookingRequestOf(conversation)?.at ?? "");
    contacts.set(id, {
      chat: { conversationId: id, customerName: conversation.customer_name },
      phone,
      firstInboundAt,
      outcome: sheetOutcome(conversation),
      requestPending: requestAt >= firstInboundAt && requestAt <= cutoff,
    });
    if (!phone) continue;
    const canonical = canonicalPhone(rawPhone);
    for (const variant of [rawPhone, canonical, canonical?.slice(1), phone, `0${phone}`]) {
      if (variant) phoneVariants.add(variant);
    }
  }

  type StageChange = { aggregate_id: string; occurred_at: string; payload: { to?: string } | null };
  const stageSetAt = new Map<string, number>();
  const conflicts = [...contacts.keys()].filter((id) => sheetConflicts(conversations.get(id)!));
  for (const batch of chunks(conflicts, ID_BATCH)) {
    const events = await pagedRows<StageChange>((from, to) =>
      admin.from("operation_events")
        .select("aggregate_id, occurred_at, payload")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .eq("aggregate_type", "conversation")
        .eq("event_type", "conversation.stage_changed")
        .in("aggregate_id", batch)
        .order("occurred_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    );
    for (const event of events) {
      if (event.payload?.to === conversations.get(event.aggregate_id)?.metadata?.booking_stage) {
        stageSetAt.set(event.aggregate_id, Date.parse(event.occurred_at));
      }
    }
  }
  for (const [id, contact] of contacts) {
    const conversation = conversations.get(id)!;
    contact.outcome = sheetOutcome(conversation, stageSetAt.get(id));
    const stage = conversation.metadata?.booking_stage;
    if (stage === "collecting_details" || stage === "awaiting_confirmation") {
      contact.requestPending = true;
      contact.pendingStage = stage;
    }
  }

  type Reservation = {
    customer_phone: string;
    first_seen_at: string;
    removed_at: string | null;
    status: string;
    booked_at: string | null;
    booking_status: string | null;
  };
  const bookings = new Map<string, RekazBookingMatch[]>();
  for (const batch of chunks([...phoneVariants], ID_BATCH)) {
    const rows = await pagedRows<Reservation>((from, to) =>
      admin.from("rekaz_reservations")
        .select("customer_phone, first_seen_at, removed_at, status, booked_at:payload->>bookedAt, booking_status:payload->>status")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("customer_phone", batch)
        .gte("first_seen_at", rangeStart)
        .order("first_seen_at", { ascending: true })
        .order("source_id", { ascending: true })
        .range(from, to),
    );
    for (const row of rows) {
      const phone = normalizePhone(row.customer_phone);
      const bookedAt = Date.parse(row.booked_at || row.first_seen_at);
      if (!Number.isFinite(bookedAt) || bookedAt > cutoff) continue;
      const status = (row.booking_status || row.status).toLowerCase();
      const state = status === "cancelled" || row.removed_at
        ? "cancelled"
        : status === "pending" ? "pending" : "booked";
      const matches = bookings.get(phone) ?? [];
      matches.push({ bookedAt, state });
      bookings.set(phone, matches);
    }
  }
  return { contacts, bookings };
}

export async function summarizeDailyChats(rawDay?: string | null): Promise<DailyChatSummary | null> {
  if (!isBotConfigured()) return null;
  const day = validateSummaryDay(rawDay);
  const admin = getAdminSupabaseClient();
  const rangeStart = `${day}T00:00:00+03:00`;
  const dayEnd = `${day}T23:59:59.999+03:00`;
  const coveredUntil = new Date(Math.min(Date.now(), Date.parse(dayEnd))).toISOString();
  const startedAt = Date.now();

  const messages = await pagedRows<AnalysisMessage>((from, to) =>
    admin
      .from("messages")
      .select(
        "id, conversation_id, role, sender_team_member_id, content, message_type, metadata, created_at, conversations!inner(restaurant_id)",
      )
      .eq("conversations.restaurant_id", KIARA_RESTAURANT_ID)
      .gte("created_at", rangeStart)
      .lte("created_at", coveredUntil)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  const candidateIds = [...new Set(messages.map((row) => row.conversation_id))];

  const conversations = new Map<string, ConversationRow>();
  const assignments: AssignmentRow[] = [];
  for (const batch of chunks(candidateIds, ID_BATCH)) {
    const [conversationResult, assignmentResult] = await Promise.all([
      admin
        .from("conversations")
        .select("id, customer_name, customer_phone, started_at, assigned_to, metadata")
        .in("id", batch),
      admin
        .from("conversation_label_assignments")
        .select("conversation_id, label_id, assigned_at")
        .in("conversation_id", batch),
    ]);
    if (conversationResult.error) throw new Error(conversationResult.error.message);
    if (assignmentResult.error) throw new Error(assignmentResult.error.message);
    for (const row of (conversationResult.data ?? []) as ConversationRow[]) {
      if (isGroupConversation(row)) continue;
      if (row.customer_name && EXCLUDED_CONVERSATION_NAMES.has(row.customer_name)) continue;
      conversations.set(row.id, row);
    }
    assignments.push(...((assignmentResult.data ?? []) as AssignmentRow[]));
  }
  const conversationIds = candidateIds.filter((id) => conversations.has(id));

  const [labelResult, memberResult] = await Promise.all([
    admin.from("conversation_labels").select("id, name, color").eq("restaurant_id", KIARA_RESTAURANT_ID),
    admin.from("team_members").select("id, full_name").eq("restaurant_id", KIARA_RESTAURANT_ID),
  ]);
  if (labelResult.error) throw new Error(labelResult.error.message);
  if (memberResult.error) throw new Error(memberResult.error.message);
  const labelById = new Map(((labelResult.data ?? []) as LabelRow[]).map((label) => [label.id, label]));
  const memberName = new Map(
    ((memberResult.data ?? []) as { id: string; full_name: string | null }[]).map((member) => [
      member.id,
      member.full_name?.trim().split(/\s+/)[0] || "موظفة",
    ]),
  );

  const byConversation = new Map<string, AnalysisMessage[]>();
  for (const row of messages) {
    if (!conversations.has(row.conversation_id)) continue;
    const bucket = byConversation.get(row.conversation_id) ?? [];
    bucket.push(row);
    byConversation.set(row.conversation_id, bucket);
  }
  const cutoff = Date.parse(coveredUntil);
  const bookingDataPromise = loadBookingMatches(admin, conversations, byConversation, rangeStart, cutoff).catch((error) => {
    console.error("[daily-summary] booking matching failed", error instanceof Error ? error.message : error);
    return null;
  });
  const labelsOf = new Map<string, { label: LabelRow; addedToday: boolean }[]>();
  for (const row of assignments) {
    const label = labelById.get(row.label_id);
    if (!label || !conversations.has(row.conversation_id)) continue;
    const list = labelsOf.get(row.conversation_id) ?? [];
    list.push({ label, addedToday: Boolean(row.assigned_at && row.assigned_at >= rangeStart && riyadhDay(new Date(row.assigned_at)) === day) });
    labelsOf.set(row.conversation_id, list);
  }

  // Counted, never asked of the model.
  let customerMessages = 0;
  let staffReplies = 0;
  let automatedReplies = 0;
  for (const id of conversationIds) {
    for (const row of byConversation.get(id) ?? []) {
      const s = speaker(row);
      if (s === "customer") customerMessages += 1;
      else if (isHuman(s)) staffReplies += 1;
      else if (s === "bot" || s === "automated") automatedReplies += 1;
    }
  }
  const chatOf = (id: string): DailySummaryChat => ({
    conversationId: id,
    customerName: conversations.get(id)?.customer_name ?? null,
  });
  const waitingNow = conversationIds
    .map((id) => ({ id, since: waitingSinceOf(byConversation.get(id) ?? []) }))
    .filter((item): item is { id: string; since: string } => Boolean(item.since))
    .sort((a, b) => a.since.localeCompare(b.since))
    .map((item) => ({ ...chatOf(item.id), waitingSince: item.since }));
  const waitingIds = new Set(waitingNow.map((item) => item.conversationId));
  const newCustomers = conversationIds.filter((id) => {
    const started = conversations.get(id)?.started_at;
    return started ? riyadhDay(new Date(started)) === day : false;
  }).length;

  const labelTally = new Map<string, { label: LabelRow; ids: string[]; addedToday: number }>();
  for (const id of conversationIds) {
    for (const { label, addedToday } of labelsOf.get(id) ?? []) {
      const entry = labelTally.get(label.id) ?? { label, ids: [], addedToday: 0 };
      entry.ids.push(id);
      if (addedToday) entry.addedToday += 1;
      labelTally.set(label.id, entry);
    }
  }
  const tallies = [...labelTally.values()].sort((a, b) => b.ids.length - a.ids.length);
  const unlabelledCount = conversationIds.filter((id) => !(labelsOf.get(id)?.length)).length;

  const bookingData = await bookingDataPromise;
  const unbookedIds = new Set(bookingData && [...bookingData.contacts.values()]
    .filter((contact) => contact.outcome !== "booked").map((contact) => contact.chat.conversationId));
  // Read the chats needing booking analysis first, then keep the original priority.
  const ranked = [...conversationIds].sort((a, b) => {
    const needsBookingAnalysis = Number(unbookedIds.has(b)) - Number(unbookedIds.has(a));
    if (needsBookingAnalysis) return needsBookingAnalysis;
    const waiting = Number(waitingIds.has(b)) - Number(waitingIds.has(a));
    if (waiting) return waiting;
    const labelled = Number(Boolean(labelsOf.get(b)?.length)) - Number(Boolean(labelsOf.get(a)?.length));
    if (labelled) return labelled;
    return (byConversation.get(b)?.length ?? 0) - (byConversation.get(a)?.length ?? 0);
  });

  const SPEAKER_LABEL: Record<Speaker, string> = {
    customer: "العميلة",
    her: "الموظفة",
    colleague: "الموظفة",
    bot: "البوت",
    automated: "رسالة آلية",
    system: "النظام",
  };
  const refs = new Map<string, string>();
  const evidenceByRef = new Map<string, string[]>();
  const blocks: string[] = [];
  let budget = MAX_TRANSCRIPT_CHARS;
  for (const id of ranked) {
    if (refs.size >= MAX_CONVERSATIONS) break;
    const conversation = conversations.get(id)!;
    const ref = `م${refs.size + 1}`;
    const labels = labelsOf.get(id) ?? [];
    const title = [
      conversation.customer_name || "عميلة",
      labels.length
        ? `· التصنيفات: ${labels.map(({ label, addedToday }) => (addedToday ? `${label.name} (أُضيف اليوم)` : label.name)).join("، ")}`
        : "· بلا تصنيف",
      conversation.assigned_to ? `· المسؤولة: ${memberName.get(conversation.assigned_to) ?? "موظفة"}` : "· غير مسندة",
      waitingIds.has(id) ? "· (تنتظر ردًا الآن)" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const excerpts = (byConversation.get(id) ?? [])
      .filter((row) => row.role !== "system")
      .slice(-MAX_MESSAGES_PER_CONVERSATION)
      .map((row) => {
        const s = speaker(row);
        const who =
          isHuman(s) && row.sender_team_member_id
            ? `الموظفة ${memberName.get(row.sender_team_member_id) ?? ""}`.trim()
            : isHuman(s)
              ? "الفريق (من الجوال)"
              : SPEAKER_LABEL[s];
        const body = row.content?.replace(/\s+/g, " ").trim().slice(0, MAX_MESSAGE_CHARS) ?? "";
        const displayBody = body || `[${row.message_type && row.message_type !== "text" ? row.message_type : "رسالة فارغة"}]`;
        return { body, line: `[${timeFormat.format(new Date(row.created_at))} · ${who}] ${displayBody}` };
      });
    const block = [`### ${ref} — ${title}`, ...excerpts.map((excerpt) => excerpt.line)].join("\n");
    if (block.length > budget && refs.size > 0) break;
    budget -= block.length;
    refs.set(ref, id);
    evidenceByRef.set(ref, excerpts.map((excerpt) => excerpt.body).filter(Boolean));
    blocks.push(block);
  }

  const facts: DailyChatSummary["facts"] = {
    chats: conversationIds.length,
    newCustomers,
    customerMessages,
    staffReplies,
    automatedReplies,
    waitingNow,
    chatsRead: refs.size,
  };
  const bookingOutcomes = (findings = new Map<string, BookingFindingDetail>()) =>
    bookingData ? summarizeBookingOutcomes(bookingData.contacts, bookingData.bookings, cutoff, findings) : null;
  const baseBookingOutcomes = bookingOutcomes();
  const emptySummary = (aiUnavailable: boolean): DailyChatSummary => ({
    day,
    coveredUntil,
    bookingOutcomes: baseBookingOutcomes,
    headline: "",
    overview: "",
    sentiment: "mixed",
    topics: [],
    labels: tallies.map(({ label, ids, addedToday }) => ({
      id: label.id,
      name: label.name,
      color: label.color,
      count: ids.length,
      addedToday,
      summary: "",
      chats: ids.map(chatOf),
    })),
    unlabelled: { count: unlabelledCount, summary: "" },
    attention: [],
    opportunities: [],
    teamNote: "",
    facts,
    ...(aiUnavailable ? { aiUnavailable } : {}),
  });
  if (!conversationIds.length) {
    return { ...emptySummary(false), headline: "لا توجد محادثات في هذا اليوم بعد." };
  }

  const bookingRefs = [...refs].filter(([, id]) => unbookedIds.has(id)).map(([ref]) => ref);
  const pendingIds = new Set(baseBookingOutcomes?.pending.map((chat) => chat.conversationId));
  const pendingRefs = [...refs].filter(([, id]) => pendingIds.has(id)).map(([ref]) => ref);
  const prompt = [
    "## الحقائق المحسوبة من النظام",
    `اليوم: ${day} (حتى ${timeFormat.format(new Date(coveredUntil))} بتوقيت الرياض)`,
    `محادثات فيها رسائل اليوم: ${facts.chats} (المعروض أدناه ${refs.size})، منها عميلات جديدات: ${newCustomers}`,
    `رسائل العميلات: ${customerMessages} · ردود الموظفات: ${staffReplies} · ردود آلية أو البوت: ${automatedReplies}`,
    `محادثات تنتظر ردًا من الفريق الآن: ${waitingNow.length}`,
    `محادثات بلا تصنيف: ${unlabelledCount}`,
    "## التصنيفات على محادثات اليوم",
    ...(tallies.length
      ? tallies.map(({ label, ids, addedToday }) => `- ${label.name}: ${ids.length} محادثة (أُضيف اليوم إلى ${addedToday})`)
      : ["- لا توجد"]),
    "",
    "## أسباب عدم الحجز",
    `حللي bookingFindings فقط لهذه الرموز التي تظهر ضمن لم يحجزن في تقرير عملاء اليوم: ${bookingRefs.join("، ") || "لا يوجد"}.`,
    `حالات قيد المتابعة من النظام: ${pendingRefs.join("، ") || "لا يوجد"}. افحصي كل واحدة على حدة، خصوصًا آخر الرسائل.`,
    "لكل طلب معلق بدليل في الرسائل، اكتبي في waitingFor ما الخطوة التي لم تتم بالضبط، وفي nextAction إجراء الفريق الآن. إذا كان الدور على العميلة، وضحي ماذا يتابع الفريق ومتى فقط إذا ورد وقت متفق عليه.",
    "اذكري الخدمة أو الموعد أو طريقة الدفع إذا كانت مرتبطة بالخطوة ومذكورة. لا تفترضي نقص البيانات أو الدفع أو أن التوافر تحقق. إذا لم يتضح المطلوب اتركي waitingFor وnextAction فارغين.",
    "أعيدي pending فقط عندما تؤكد الرسائل أن طلب حجز محدد ما زال في انتظار خطوة واضحة، وليس لمجرد وجود استفسار أو صمت.",
    "اذكري السبب فقط إذا أوضحت الرسائل أنه عائق أمام الحجز. السؤال عن السعر أو الدفع وحده لا يكفي.",
    "لا تستنتجي أن العميلة لم ترد من مجرد غياب رسائل لاحقة. لا تصنفي متابعة حجز سابق إلا إذا كان واضحًا أنها لا تطلب حجزًا جديدًا.",
    ...Object.entries(BOOKING_REASON_LABELS).map(([kind, label]) => `${kind}: ${label}`),
    "",
    "## المحادثات (كل سطر: [الساعة · المتحدث] النص)",
    blocks.join("\n\n"),
  ].join("\n");

  const modelStarted = Date.now();
  let object: ModelOutput | null = null;
  try {
    ({ object } = await generateObject({
      model: googleAI(MODEL),
      schema: jsonSchema<ModelOutput>(SCHEMA),
      system: SYSTEM_PROMPT,
      providerOptions: { google: { thinkingConfig: { thinkingLevel: "low" } } },
      abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      prompt,
    }));
  } catch (error) {
    console.error("[daily-summary] model failed", error instanceof Error ? error.message : error);
  }
  console.info("[daily-summary] timing", {
    prepMs: modelStarted - startedAt,
    modelMs: Date.now() - modelStarted,
    promptChars: prompt.length,
    chats: conversationIds.length,
    chatsRead: refs.size,
  });
  if (!object) return emptySummary(true);

  const base = emptySummary(false);
  const findings = new Map<string, BookingFindingDetail>();
  for (const finding of object.bookingFindings ?? []) {
    const ref = finding.ref.trim().replace(/^#/, "");
    const id = refs.get(ref);
    const evidence = finding.evidence.replace(/\s+/g, " ").trim();
    if (
      id && unbookedIds.has(id) && !findings.has(id) && evidence.length >= 4 &&
      (finding.kind === "pending" || Object.hasOwn(BOOKING_REASON_LABELS, finding.kind)) &&
      evidenceByRef.get(ref)?.some((body) => body.includes(evidence))
    ) {
      const waitingFor = finding.waitingFor?.trim().slice(0, 240);
      const nextAction = finding.nextAction?.trim().slice(0, 240);
      const followUp = waitingFor && nextAction ? { waitingFor, nextAction } : undefined;
      findings.set(id, { kind: finding.kind, evidence, followUp });
    }
  }
  const insightFor = new Map(
    (object.labelInsights ?? []).map((item) => [item.label.trim(), item.summary.trim()]),
  );
  const firstRef = (ref: string) => resolveRefs([ref], refs)[0];
  return {
    ...base,
    bookingOutcomes: bookingOutcomes(findings),
    headline: object.headline?.trim() ?? "",
    overview: object.overview?.trim() ?? "",
    sentiment: object.sentiment ?? "mixed",
    topics: (object.topics ?? [])
      .map((topic) => ({
        title: topic.title.trim(),
        summary: topic.summary.trim(),
        chats: resolveRefs(topic.refs ?? [], refs).map(chatOf),
      }))
      .filter((topic) => topic.title),
    labels: base.labels.map((label) => ({ ...label, summary: insightFor.get(label.name.trim()) ?? "" })),
    unlabelled: { count: unlabelledCount, summary: unlabelledCount ? object.unlabelledInsight?.trim() ?? "" : "" },
    attention: (object.attention ?? []).flatMap((item) => {
      const id = firstRef(item.ref);
      return id
        ? [{ severity: item.severity, reason: item.reason.trim(), suggestedAction: item.suggestedAction.trim(), chat: chatOf(id) }]
        : [];
    }),
    opportunities: (object.opportunities ?? []).flatMap((item) => {
      const id = firstRef(item.ref);
      return id ? [{ note: item.note.trim(), chat: chatOf(id) }] : [];
    }),
    teamNote: object.teamNote?.trim() ?? "",
  };
}

// ---------------------------------------------------------------------------
// Saved summaries. A summary is only written when the owner presses the
// button; every run is kept, and the screens open on the newest with the
// earlier ones listed under it. A failed save never costs her the summary.

export type SavedDailySummary = { id: string | null; createdAt: string; summary: DailyChatSummary };

/** Saved runs, newest first, across days: the history the owner scrolls back through. */
export async function recentDailySummaries(limit = 20): Promise<SavedDailySummary[]> {
  const { data, error } = await getAdminSupabaseClient()
    .from("daily_chat_summaries")
    .select("id, created_at, report")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    id: row.id as string,
    createdAt: row.created_at as string,
    summary: row.report as DailyChatSummary,
  }));
}

export async function saveDailySummary(
  summary: DailyChatSummary,
  requestedBy: string | null,
): Promise<SavedDailySummary> {
  const { data, error } = await getAdminSupabaseClient()
    .from("daily_chat_summaries")
    .insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      day: summary.day,
      requested_by: requestedBy,
      report: summary,
      ai_unavailable: Boolean(summary.aiUnavailable),
    })
    .select("id, created_at")
    .single();
  if (error) {
    console.error("[daily-summary] save failed", error.message);
    return { id: null, createdAt: new Date().toISOString(), summary };
  }
  return { id: data.id as string, createdAt: data.created_at as string, summary };
}
