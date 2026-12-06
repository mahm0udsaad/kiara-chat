"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, Clock, MessageSquare, RefreshCw, Sparkles, Tag, TrendingUp, UserPlus } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/format";
import { LABEL_CHIP_CLASSES } from "@/lib/label-colors";
import type { DailySummaryChat, SavedDailySummary } from "@/lib/daily-chat-summary";

const todayInRiyadh = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(),
  );

const timeLabel = new Intl.DateTimeFormat("ar", { timeZone: "Asia/Riyadh", hour: "numeric", minute: "2-digit" });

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

export function DailySummaryCard() {
  const today = todayInRiyadh();
  const [day, setDay] = useState(today);
  const [saved, setSaved] = useState<SavedDailySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);
  const autoRan = useRef(new Set<string>());

  const generate = useCallback(async (target: string) => {
    setGenerating(true);
    setError(null);
    try {
      const response = await fetch("/api/reports/daily-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ day: target }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "تعذّر تلخيص المحادثات");
      setSaved(json.saved ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذّر تلخيص المحادثات");
    } finally {
      setGenerating(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/reports/daily-summary?day=${day}`, { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json.error || "تعذّر تحميل ملخص اليوم");
        if (cancelled) return;
        setSaved(json.saved ?? null);
        // First visit of the day: write one without making her ask.
        if (!json.saved && day === today && !autoRan.current.has(day)) {
          autoRan.current.add(day);
          void generate(day);
        }
      })
      .catch((cause) => !cancelled && setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [day, today, generate]);

  const changeDay = (next: string) => {
    if (!next || next === day) return;
    setLoading(true);
    setError(null);
    setSaved(null);
    setDay(next);
  };

  const summary = saved?.summary ?? null;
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
                ? `يشمل الرسائل حتى ${timeLabel.format(new Date(saved.summary.coveredUntil))} · كُتب ${formatRelativeTime(saved.createdAt)}`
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
          onChange={(event) => changeDay(event.target.value)}
          aria-label="يوم الملخص"
          className="h-9 rounded-lg border bg-[var(--surface)] px-2 text-sm"
        />
        <button
          type="button"
          onClick={() => void generate(day)}
          disabled={busy}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--brand)] px-3 text-sm font-medium text-white disabled:opacity-60"
        >
          <RefreshCw size={14} aria-hidden="true" className={cn(generating && "animate-spin")} />
          {saved ? "تحديث" : "لخّصي"}
        </button>
      </div>

      {expanded ? (
        <div className="space-y-3 px-4 pb-4">
          {generating ? (
            <p className="rounded-xl bg-[var(--brand-soft)] p-3 text-sm text-[var(--brand)]">
              جارٍ قراءة محادثات اليوم وتصنيفاتها… قد يستغرق ذلك حتى دقيقة.
            </p>
          ) : null}
          {loading && !generating ? <p className="text-sm text-muted-foreground">جارٍ التحميل…</p> : null}
          {error ? <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p> : null}
          {!busy && !error && !summary ? (
            <p className="text-sm text-muted-foreground">لا يوجد ملخص لهذا اليوم بعد. اضغطي «لخّصي».</p>
          ) : null}

          {summary ? (
            <>
              {summary.aiUnavailable ? (
                <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
                  لم يكتمل تحليل الذكاء الاصطناعي هذه المرة؛ الأرقام أدناه صحيحة. جرّبي «تحديث» بعد قليل.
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
        </div>
      ) : null}
    </div>
  );
}
