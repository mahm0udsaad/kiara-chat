"use client";

import { useState } from "react";
import { Leaf, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LOYALTY_MESSAGE_MAX } from "@/lib/loyalty-types";

/**
 * Writes a Wallet message to card holders — all of them, or one card.
 *
 * True confirmation (AGENTS.md): «مراجعة» opens a confirm step that shows the
 * exact text that will land on the lock screen, still editable, next to a
 * preview of how it appears. Nothing is added to the text; the «كيارا سبا» line in
 * the preview is Wallet's own heading (the pass name), shown as such.
 */
export function LoyaltyMessageComposer({
  cardId = null,
  audienceLabel,
  onSent,
}: {
  cardId?: string | null;
  /** e.g. «كل البطاقات (٣٢)» or the customer's name. */
  audienceLabel: string;
  onSent?: (result: { cards: number; devices: number }) => void;
}) {
  const [body, setBody] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const text = body.trim();
  const tooLong = text.length > LOYALTY_MESSAGE_MAX;

  const send = async () => {
    if (!text || tooLong || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/loyalty/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: text, cardId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "تعذّر الإرسال");
        return;
      }
      const ar = (n: number) => Number(n).toLocaleString("ar-SA");
      setDone(
        `أُرسل إلى ${ar(data.cards)} بطاقة — وصل لشاشة القفل في ${ar(data.devices)} جهاز (البطاقات المضافة إلى Apple Wallet).`,
      );
      setBody("");
      setReviewing(false);
      onSent?.(data);
    } catch {
      setError("تعذّر الإرسال");
    } finally {
      setSending(false);
    }
  };

  const textarea = (
    <textarea
      value={body}
      onChange={(e) => {
        setBody(e.target.value);
        setDone(null);
      }}
      rows={3}
      maxLength={LOYALTY_MESSAGE_MAX + 50}
      placeholder="مثال: عرض نهاية الأسبوع — خصم ٢٠٪ على جلسات المساج"
      className="w-full resize-none rounded-xl border bg-[var(--background)] p-3 text-sm leading-6 outline-none focus:border-[var(--brand)]"
    />
  );

  return (
    <div className="space-y-3">
      {!reviewing ? (
        <>
          {textarea}
          <div className="flex items-center justify-between gap-2">
            <span className={"text-xs " + (tooLong ? "text-red-600" : "text-muted-foreground")}>
              {text.length.toLocaleString("ar-SA")} / {LOYALTY_MESSAGE_MAX.toLocaleString("ar-SA")}
            </span>
            <Button size="sm" disabled={!text || tooLong} onClick={() => setReviewing(true)}>
              مراجعة قبل الإرسال
            </Button>
          </div>
        </>
      ) : (
        <div className="space-y-3 rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] p-3">
          <p className="text-sm font-semibold text-[var(--foreground)]">
            سيصل هذا النص كما هو إلى: {audienceLabel}
          </p>
          {textarea}
          <LockScreenPreview text={text} />
          <p className="text-xs text-muted-foreground">
            «كيارا سبا» في الأعلى هو اسم البطاقة يضيفه Apple Wallet تلقائياً. يظهر النص أيضاً في
            صفحة البطاقة تحت «رسالة من كيارا».
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setReviewing(false)} disabled={sending}>
              رجوع
            </Button>
            <Button size="sm" onClick={send} disabled={!text || tooLong || sending}>
              {sending ? <Loader2 className="animate-spin" data-icon="inline-start" /> : null}
              تأكيد الإرسال
            </Button>
          </div>
        </div>
      )}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {done ? <p className="text-sm text-emerald-700">{done}</p> : null}
    </div>
  );
}

export function LockScreenPreview({ text }: { text: string }) {
  return (
    <div className="rounded-2xl bg-slate-900/85 p-3 text-white shadow-inner">
      <div className="flex items-start gap-2.5 rounded-xl bg-white/15 p-2.5 backdrop-blur">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#11361d]">
          <Leaf size={15} className="text-[#d5c09a]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between text-[11px] text-white/70">
            <span className="font-semibold text-white">كيارا سبا</span>
            <span>الآن</span>
          </div>
          <p className="mt-0.5 whitespace-pre-line break-words text-[13px] leading-5">
            {text || "…"}
          </p>
        </div>
      </div>
    </div>
  );
}
