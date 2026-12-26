"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, Clock, History, MessageSquare, RefreshCw, Sparkles, Tag, TrendingUp, UserPlus } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/format";
import { LABEL_CHIP_CLASSES } from "@/lib/label-colors";
import type { DailyBookingOutcomes } from "@/lib/daily-booking-outcomes";
import type { DailySummaryChat, SavedDailySummary } from "@/lib/daily-chat-summary";

const todayInRiyadh = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(),
  );

const timeLabel = new Intl.DateTimeFormat("ar", { timeZone: "Asia/Riyadh", hour: "numeric", minute: "2-digit" });
const dayLabel = new Intl.DateTimeFormat("ar", { timeZone: "Asia/Riyadh", weekday: "long", day: "numeric", month: "long" });
const formatDay = (day: string) => dayLabel.format(new Date(`${day}T12:00:00+03:00`));
const keyOf = (item: SavedDailySummary) => item.id ?? item.createdAt;

const SENTIMENT = {
  positive: { label: "مزاج العميلات إيجابي", className: "bg-emerald-100 text-emerald-700" },
  mixed: { label: "مزاج العميلات متباين", className: "bg-amber-100 text-amber-700" },
  negative: { label: "مزاج العميلات سلبي", className: "bg-red-100 text-red-700" },
} as const;

const SEVERITY = {
  high: { label: "عاجل", className: "bg-red-100 text-red-700" },
  medium: { label: "مهم", className: "bg-amber-100 text-amber-700" },
  low: { label: "للمتابعة", className: "bg-slate-100 text-slate-600" },
} as const;

function ChatLink({ chat }: { chat: DailySummaryChat }) {
  return (
    <a
      href={`/inbox?c=${chat.conversationId}`}
      className="rounded-full border bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--brand)] hover:bg-[var(--brand-soft)]"
    >
      {chat.customerName?.trim() || "عميلة"}
    </a>
  );
}

function ChatLinks({ chats, max = 6 }: { chats: DailySummaryChat[]; max?: number }) {
  const [all, setAll] = useState(false);
  if (!chats.length) return null;
  const shown = all ? chats : chats.slice(0, max);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {shown.map((chat) => (
        <ChatLink key={chat.conversationId} chat={chat} />
      ))}
      {chats.length > max && !all ? (
        <button type="button" onClick={() => setAll(true)} className="text-[11px] text-muted-foreground underline">
          +{(chats.length - max).toLocaleString("ar")}
        </button>
      ) : null}
    </div>
  );
}

function Fact({ icon, label, value, warn }: { icon: React.ReactNode; label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-xl border bg-[var(--surface)] p-2.5">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {icon}
        <span className="text-[11px]">{label}</span>
      </div>
      <p className={cn("mt-0.5 text-xl font-semibold tabular-nums", warn && value > 0 && "text-amber-600")}>
        {value.toLocaleString("ar")}
      </p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t pt-3">
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function BookingOutcomes({ outcomes }: { outcomes: DailyBookingOutcomes | null }) {
  return (
    <Section title="نتائج الحجز">
      {outcomes ? (
        <>
          <p className="text-base font-semibold tabular-nums">
            {outcomes.notBooked.toLocaleString("ar")} لم يحجزن من أصل {outcomes.contacted.toLocaleString("ar")} تواصلن
          </p>
          <p className="mt-1 text-sm text-muted-foreground tabular-nums">
            {outcomes.booked.toLocaleString("ar")} حجزن · {outcomes.pending.length.toLocaleString("ar")} قيد المتابعة
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {outcomes.teamFunnel ? "نفس قائمة «لم يحجزن» في عملاء اليوم، وتشمل الحالات قيد المتابعة. تم التحقق من الحجوزات في ركاز." : "مطابقة برقم الجوال مع حجوزات ركاز خلال الفترة الموضحة."}
          </p>
          <ul className="mt-2 space-y-2">
            {[
              ...outcomes.reasons,
              { label: "السبب غير واضح", chats: outcomes.unknown },
              { label: "قيد المتابعة", chats: outcomes.pending },
            ].filter(({ chats }) => chats.length > 0).map(({ label, chats }) => (
              <li key={label} className="rounded-xl border p-2.5">
                <p className="text-sm font-medium tabular-nums">{label} · {chats.length.toLocaleString("ar")}</p>
                <ul className="mt-1 space-y-1.5">
                  {chats.map((chat) => (
                    <li key={chat.conversationId}>
                      <ChatLink chat={chat} />
                      {chat.followUp ? (
                        <div className="mt-1 text-sm">
                          <p><strong>بانتظار:</strong> {chat.followUp.waitingFor}</p>
                          <p><strong>خطوة الفريق:</strong> {chat.followUp.nextAction}</p>
                        </div>
                      ) : null}
                      {chat.evidence ? (
                        <p className="text-xs text-muted-foreground">«{chat.evidence}»</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      ) : <p className="text-sm text-amber-700">تعذّرت مطابقة الحجوزات مع ركاز.</p>}
    </Section>
  );
}

export function DailySummaryCard() {
  const today = todayInRiyadh();
  const [day, setDay] = useState(today);
  const [history, setHistory] = useState<SavedDailySummary[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [showHistory, setShowHistory] = useState(false);

  // Only the button writes a summary; every run is kept beside the earlier ones.
  const analyze = async () => {
    setGenerating(true);
    setError(null);
    try {
      const response = await fetch("/api/reports/daily-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "تعذّر تحليل المحادثات");
      const run = json.saved as SavedDailySummary;
      setHistory((current) => [run, ...current.filter((item) => !run.id || item.id !== run.id)]);
      setSelectedKey(keyOf(run));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذّر تحليل المحادثات");
    } finally {
      setGenerating(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/api/reports/daily-summary", { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json.error || "تعذّر تحميل التحليلات السابقة");
        if (!cancelled) setHistory((json.history ?? []) as SavedDailySummary[]);
      })
      .catch((cause) => !cancelled && setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const saved = history.find((item) => keyOf(item) === selectedKey) ?? history[0] ?? null;
  const summary = saved?.summary ?? null;
  const earlier = history.filter((item) => item !== saved);
  const busy = loading || generating;

  return (
    <div className="mb-6 rounded-2xl border bg-[var(--surface)]">
      <div className="flex flex-wrap items-center gap-2 p-4">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-right"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--brand-soft)] text-[var(--brand)]">
            <Sparkles size={16} aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="block font-semibold">ملخص المحادثات بالذكاء الاصطناعي</span>
            <span className="block truncate text-xs text-muted-foreground">
              {saved
                ? `${formatDay(saved.summary.day)} · حتى ${timeLabel.format(new Date(saved.summary.coveredUntil))} · حُلّل ${formatRelativeTime(saved.createdAt)}`
                : "يقرأ محادثات اليوم وتصنيفاتها ويخبرك بما يحدث"}
            </span>
          </span>
          <ChevronDown
            size={18}
            aria-hidden="true"
            className={cn("shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")}
          />
        </button>
        <input
          type="date"
          value={day}
          max={today}
          onChange={(event) => event.target.value && setDay(event.target.value)}
          aria-label="اليوم المراد تحليله"
          className="h-9 rounded-lg border bg-[var(--surface)] px-2 text-sm"
        />
        <button
          type="button"
          onClick={() => void analyze()}
          disabled={generating}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-3 text-sm font-medium text-white disabled:opacity-60"
        >
          {generating ? (
            <RefreshCw size={14} aria-hidden="true" className="animate-spin" />
          ) : (
            <Sparkles size={14} aria-hidden="true" />
          )}
          {generating ? "جارٍ التحليل…" : day === today ? "حلّلي محادثات اليوم" : "حلّلي هذا اليوم"}
        </button>
      </div>

      {expanded ? (
        <div className="space-y-3 px-4 pb-4">
          {generating ? (
            <p className="rounded-xl bg-[var(--brand-soft)] p-3 text-sm text-[var(--brand)]">
              جارٍ قراءة المحادثات وتصنيفاتها… قد يستغرق ذلك حتى دقيقة. يبقى التحليل السابق محفوظًا.
            </p>
          ) : null}
          {loading && !generating ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p> : null}
          {error ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
          {!busy && !error && !summary ? (
            <p className="text-sm text-muted-foreground">لا توجد تحليلات بعد. اضغطي «حلّلي محادثات اليوم».</p>
          ) : null}

          {summary ? (
            <>
              {summary.bookingOutcomes !== undefined ? <BookingOutcomes outcomes={summary.bookingOutcomes} /> : null}
              {summary.aiUnavailable ? (
                <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
                  لم يكتمل تحليل الذكاء الاصطناعي هذه المرة؛ الأرقام أدناه صحيحة. أعيدي التحليل بعد قليل.
                </p>
              ) : null}

              {summary.headline ? (
                <div>
                  <div className="flex flex-wrap items-start gap-2">
                    <p className="flex-1 text-base font-semibold">{summary.headline}</p>
                    {!summary.aiUnavailable && summary.facts.chats > 0 ? (
                      <span className={cn("rounded-full px-2 py-0.5 text-[11px]", SENTIMENT[summary.sentiment].className)}>
                        {SENTIMENT[summary.sentiment].label}
                      </span>
                    ) : null}
                  </div>
                  {summary.overview ? (
                    <p className="mt-1.5 text-sm leading-7 text-[var(--foreground)]/90">{summary.overview}</p>
                  ) : null}
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <Fact icon={<MessageSquare size={13} aria-hidden="true" />} label="محادثات اليوم" value={summary.facts.chats} />
                <Fact icon={<UserPlus size={13} aria-hidden="true" />} label="عميلات جديدات" value={summary.facts.newCustomers} />
                <Fact icon={<MessageSquare size={13} aria-hidden="true" />} label="رسائل العميلات" value={summary.facts.customerMessages} />
                <Fact icon={<MessageSquare size={13} aria-hidden="true" />} label="ردود الموظفات" value={summary.facts.staffReplies} />
                <Fact
                  icon={<Clock size={13} aria-hidden="true" />}
                  label="تنتظر ردًا الآن"
                  value={summary.facts.waitingNow.length}
                  warn
                />
              </div>

              {summary.attention.length ? (
                <Section title="يحتاج انتباهك">
                  <ul className="space-y-2">
                    {summary.attention.map((item, index) => (
                      <li key={`${item.chat.conversationId}-${index}`} className="rounded-xl border p-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <AlertTriangle size={14} aria-hidden="true" className="text-amber-600" />
                          <span className={cn("rounded-full px-2 py-0.5 text-[11px]", SEVERITY[item.severity].className)}>
                            {SEVERITY[item.severity].label}
                          </span>
                          <ChatLink chat={item.chat} />
                        </div>
                        <p className="mt-1.5 text-sm">{item.reason}</p>
                        {item.suggestedAction ? (
                          <p className="mt-1 text-xs text-muted-foreground">المطلوب: {item.suggestedAction}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}

              {summary.labels.length || summary.unlabelled.count ? (
                <Section title="ما يحدث تحت كل تصنيف">
                  <ul className="space-y-2">
                    {summary.labels.map((label) => (
                      <li key={label.id} className="rounded-xl border p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={cn("rounded-full border px-2 py-0.5 text-[11px]", LABEL_CHIP_CLASSES[label.color])}>
                            {label.name}
                          </span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {label.count.toLocaleString("ar")} محادثة
                            {label.addedToday ? ` · أُضيف اليوم إلى ${label.addedToday.toLocaleString("ar")}` : ""}
                          </span>
                        </div>
                        {label.summary ? <p className="mt-1.5 text-sm">{label.summary}</p> : null}
                        <ChatLinks chats={label.chats} />
                      </li>
                    ))}
                    {summary.unlabelled.count ? (
                      <li className="rounded-xl border border-dashed p-3">
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Tag size={13} aria-hidden="true" />
                          بلا تصنيف · {summary.unlabelled.count.toLocaleString("ar")} محادثة
                        </div>
                        {summary.unlabelled.summary ? <p className="mt-1.5 text-sm">{summary.unlabelled.summary}</p> : null}
                      </li>
                    ) : null}
                  </ul>
                </Section>
              ) : null}

              {summary.topics.length ? (
                <Section title="عمّ تتحدث العميلات اليوم">
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {summary.topics.map((topic) => (
                      <li key={topic.title} className="rounded-xl border p-3">
                        <p className="text-sm font-medium">
                          {topic.title}
                          {topic.chats.length ? (
                            <span className="mr-1 text-xs font-normal text-muted-foreground tabular-nums">
                              · {topic.chats.length.toLocaleString("ar")} محادثة
                            </span>
                          ) : null}
                        </p>
                        <p className="mt-1 text-sm text-[var(--foreground)]/90">{topic.summary}</p>
                        <ChatLinks chats={topic.chats} max={4} />
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}

              {summary.opportunities.length ? (
                <Section title="فرص حجز تستحق المتابعة">
                  <ul className="space-y-1.5">
                    {summary.opportunities.map((item, index) => (
                      <li key={`${item.chat.conversationId}-${index}`} className="flex items-start gap-2 text-sm">
                        <TrendingUp size={14} aria-hidden="true" className="mt-1 shrink-0 text-emerald-600" />
                        <span className="flex-1">
                          <ChatLink chat={item.chat} /> {item.note}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}

              {summary.facts.waitingNow.length ? (
                <Section title="عميلات ينتظرن ردًا من الفريق">
                  <div className="flex flex-wrap gap-1.5">
                    {summary.facts.waitingNow.map((chat) => (
                      <a
                        key={chat.conversationId}
                        href={`/inbox?c=${chat.conversationId}`}
                        className="rounded-full border bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 hover:bg-amber-100"
                      >
                        {chat.customerName?.trim() || "عميلة"} · منذ {timeLabel.format(new Date(chat.waitingSince))}
                      </a>
                    ))}
                  </div>
                </Section>
              ) : null}

              {summary.teamNote ? (
                <Section title="أداء الفريق اليوم">
                  <p className="text-sm">{summary.teamNote}</p>
                </Section>
              ) : null}

              {summary.facts.chatsRead < summary.facts.chats ? (
                <p className="text-[11px] text-[var(--subtle)]">
                  قرأ الذكاء الاصطناعي {summary.facts.chatsRead.toLocaleString("ar")} من{" "}
                  {summary.facts.chats.toLocaleString("ar")} محادثة (المنتظرة والمصنّفة أولًا)؛ الأرقام تشمل الجميع.
                </p>
              ) : null}
            </>
          ) : null}

          {earlier.length ? (
            <section className="border-t pt-3">
              <button
                type="button"
                onClick={() => setShowHistory((value) => !value)}
                aria-expanded={showHistory}
                className="flex w-full items-center gap-1.5 text-right text-sm font-medium"
              >
                <History size={14} aria-hidden="true" />
                <span className="flex-1">التحليلات السابقة ({earlier.length.toLocaleString("ar")})</span>
                <ChevronDown
                  size={16}
                  aria-hidden="true"
                  className={cn("text-muted-foreground transition-transform", showHistory && "rotate-180")}
                />
              </button>
              {showHistory ? (
                <ul className="mt-2 divide-y rounded-xl border">
                  {earlier.map((item) => (
                    <li key={keyOf(item)}>
                      <button
                        type="button"
                        onClick={() => setSelectedKey(keyOf(item))}
                        className="w-full p-3 text-right hover:bg-[var(--brand-soft)]"
                      >
                        <span className="block text-xs text-muted-foreground">
                          {formatDay(item.summary.day)} · حتى {timeLabel.format(new Date(item.summary.coveredUntil))} ·{" "}
                          {item.summary.facts.chats.toLocaleString("ar")} محادثة
                        </span>
                        <span className="mt-0.5 block truncate text-sm">
                          {item.summary.headline || "تحليل بلا نص (الأرقام فقط)"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
