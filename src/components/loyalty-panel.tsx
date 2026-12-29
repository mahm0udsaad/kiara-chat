"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, ExternalLink, Gift, Loader2, Plus, QrCode, Send, Undo2, WalletCards } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LockScreenPreview, LoyaltyMessageComposer } from "@/components/loyalty-message-composer";
import {
  LOYALTY_BUTTON_INVITE,
  LOYALTY_BUTTON_UPDATE,
  LOYALTY_CHAT_TEXT_MAX,
  LOYALTY_MESSAGE_MAX,
  LOYALTY_VISIT_MAX,
  arDate,
  arNumber as ar,
  bookingTotals,
  inviteText,
  programLines,
  rewardGivenNotice,
  trackCount,
  trackLine,
  visitNotice,
  type LoyaltyPanelData,
  type LoyaltyTrack,
} from "@/lib/loyalty-types";
import { cn } from "@/lib/utils";

/**
 * The customer's loyalty card, in her drawer on /orders and in the chat: the
 * program's details, sending her the card, «تسجيل زيارة», the reward, and the
 * link/QR. Recording a visit starts from her Rekaz bookings, ticked and ready;
 * staff correct and confirm them. Nothing is counted without a person.
 *
 * True confirmation (AGENTS.md): the invite and every stamp notice open as an
 * editable text first, and the link the system adds is shown as its own line.
 */

/** The open chat, when the panel is shown inside one. */
export interface LoyaltyChat {
  conversationId: string;
  senderAccountId?: string;
  /** The number she sends from shows the link as a button (Meta only). */
  linkAsButton: boolean;
  /** She holds this chat, so she may send in it. */
  canReply: boolean;
  onSent: () => void;
}

type Review =
  | { kind: "invite" }
  | { kind: "visit"; added: Record<LoyaltyTrack, number>; bookings: string[] }
  | { kind: "reward_redeemed"; track: LoyaltyTrack; rewardText: string };

const WHEN = new Intl.DateTimeFormat("ar-EG", {
  timeZone: "Asia/Riyadh",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

export function LoyaltyPanel({
  phone,
  name,
  isAdmin,
  chat,
}: {
  phone: string;
  name?: string | null;
  isAdmin: boolean;
  chat?: LoyaltyChat;
}) {
  const [data, setData] = useState<LoyaltyPanelData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showComposer, setShowComposer] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState("");
  const [alsoInChat, setAlsoInChat] = useState(true);
  const [requestKey, setRequestKey] = useState("");
  const [done, setDone] = useState<string | null>(null);

  const url = `/api/loyalty/customers/${encodeURIComponent(phone)}`;

  useEffect(() => {
    // The drawer keys this panel by phone, so a new customer is a fresh mount.
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setError(body?.error?.message ?? "تعذّر تحميل بطاقة الولاء");
        else setData(body as LoyaltyPanelData);
      })
      .catch(() => !cancelled && setError("تعذّر تحميل بطاقة الولاء"));
    return () => {
      cancelled = true;
    };
  }, [url]);

  const post = useCallback(async (target: string, payload: unknown): Promise<LoyaltyPanelData | null> => {
    try {
      const res = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) return body as LoyaltyPanelData;
      const message = body?.error?.message ?? body?.error;
      setError(typeof message === "string" ? message : "تعذّر الحفظ");
    } catch {
      setError("تعذّر الحفظ، تأكدي من الاتصال");
    }
    return null;
  }, []);

  const start = (key: string) => {
    setBusy(key);
    setError(null);
    setDone(null);
    setConfirming(null);
  };

  const reload = async () => {
    const res = await fetch(url, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setData((await res.json()) as LoyaltyPanelData);
  };

  const create = async (): Promise<LoyaltyPanelData | null> => {
    start("create");
    const next = await post(url, { name: name ?? null });
    if (next) setData(next);
    setBusy(null);
    return next;
  };

  const openReview = (next: Review, from: LoyaltyPanelData) => {
    if (!from.card) return;
    setError(null);
    setDone(null);
    setConfirming(null);
    setPicking(false);
    setRequestKey(crypto.randomUUID());
    setAlsoInChat(true);
    setDraft(
      next.kind === "invite"
        ? inviteText(name ?? from.card.customerName, from.program, from.card)
        : next.kind === "visit"
          ? visitNotice(from.card, next.added)
          : rewardGivenNotice(next.rewardText),
    );
    setReview(next);
  };

  // The link has to exist before she can approve the message that carries it.
  const startInvite = async () => {
    const ready = data?.card ? data : await create();
    if (ready) openReview({ kind: "invite" }, ready);
  };

  const sendInChat = (kind: "invite" | "update", body: string) =>
    post(`/api/conversations/${chat!.conversationId}/loyalty`, {
      kind,
      body,
      senderAccountId: chat!.senderAccountId,
      idempotencyKey: requestKey,
    });

  const confirmInvite = async () => {
    start("invite");
    const sent = await sendInChat("invite", draft.trim());
    if (sent) {
      setReview(null);
      setDone("أُرسلت البطاقة في المحادثة.");
      chat!.onSent();
      await reload();
    }
    setBusy(null);
  };

  const expected = Object.fromEntries(
    (data?.card?.tracks ?? []).map((track) => [track.key, track.stamps]),
  );

  const confirmChange = async (change: Exclude<Review, { kind: "invite" }>) => {
    const before = data?.card;
    if (!before) return;
    start(change.kind);
    const text = draft.trim();
    const next = await post(`/api/loyalty/cards/${before.id}/actions`, {
      ...(change.kind === "visit"
        ? { kind: "visit", ...change.added, bookings: change.bookings }
        : { kind: "reward_redeemed", track: change.track }),
      message: text || null,
      expected,
    });
    if (!next) {
      // Someone else may have changed the card: show it as it is now.
      setReview(null);
      await reload();
      setBusy(null);
      return;
    }
    setData(next);
    setReview(null);
    const saved = change.kind === "visit" ? "سُجّلت الزيارة" : "سُلّمت المكافأة";
    if (text && offerChat && alsoInChat) {
      const sent = await sendInChat("update", text);
      setDone(sent ? `${saved} وأُرسلت رسالة في المحادثة.` : `${saved}، لكن رسالة المحادثة لم تُرسل.`);
      if (sent) chat!.onSent();
    } else {
      setDone(`${saved}.`);
    }
    setBusy(null);
  };

  const undo = async () => {
    if (!data?.card) return;
    if (confirming !== "visit_undo") {
      setConfirming("visit_undo");
      return;
    }
    start("visit_undo");
    const next = await post(`/api/loyalty/cards/${data.card.id}/actions`, {
      kind: "visit_undo",
      expected,
    });
    if (next) setData(next);
    else await reload();
    setBusy(null);
  };

  // No Wallet on her phone means no lock-screen notice: offer the chat instead.
  const offerChat = Boolean(chat?.canReply && data?.card && !data.card.inWallet);

  const copyLink = async () => {
    if (!data?.card) return;
    await navigator.clipboard.writeText(data.card.link).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const header = (
    <div className="flex items-center gap-2">
      <WalletCards size={16} className="text-[var(--brand)]" aria-hidden="true" />
      <h3 className="text-sm font-semibold">بطاقة الولاء</h3>
      {data?.card?.inWallet ? (
        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700">
          في Apple Wallet
        </span>
      ) : null}
    </div>
  );

  if (!data) {
    return (
      <section className="space-y-2 rounded-2xl border p-3">
        {header}
        {error ? (
          <p className="text-xs text-red-600">{error}</p>
        ) : (
          <Loader2 size={16} className="animate-spin text-muted-foreground" />
        )}
      </section>
    );
  }

  const program = (
    <div className="rounded-xl bg-muted/50 p-3 text-xs leading-6 text-muted-foreground">
      <ul>
        {programLines(data.program, data.card).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {data.program.terms ? <p className="whitespace-pre-line">{data.program.terms}</p> : null}
    </div>
  );
  const feedback = (
    <div aria-live="polite">
      {done ? <p className="text-xs text-emerald-700">{done}</p> : null}
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  );
  const inviteButton = chat ? (
    <Button
      size="sm"
      variant={data.card ? "secondary" : "default"}
      onClick={() => void startInvite()}
      disabled={busy !== null || !chat.canReply}
      className="col-span-2 w-full"
    >
      {busy === "create" ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Send data-icon="inline-start" />}
      {data.card ? "إرسال البطاقة في المحادثة" : "إرسال بطاقة الولاء للعميلة"}
    </Button>
  ) : null;

  if (!data.card) {
    return (
      <section className="space-y-3 rounded-2xl border p-3">
        {header}
        {data.enabled ? (
          <>
            {program}
            {inviteButton}
            <Button
              size="sm"
              variant={chat ? "outline" : "default"}
              onClick={() => void create()}
              disabled={busy !== null}
              className="w-full"
            >
              {busy === "create" && !chat ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
              {chat ? "إنشاء البطاقة بدون إرسال" : "إنشاء بطاقة ولاء"}
            </Button>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">برنامج الولاء متوقف من الإعدادات.</p>
        )}
        {feedback}
      </section>
    );
  }

  if (picking) {
    return (
      <section className="space-y-3 rounded-2xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] p-3">
        <VisitPicker
          data={data}
          onBack={() => setPicking(false)}
          onNext={(added, bookings) => openReview({ kind: "visit", added, bookings }, data)}
        />
      </section>
    );
  }

  if (review) {
    const isInvite = review.kind === "invite";
    const limit = isInvite ? LOYALTY_CHAT_TEXT_MAX : LOYALTY_MESSAGE_MAX;
    const text = draft.trim();
    const viaChat = isInvite || (offerChat && alsoInChat);
    const blocked = busy !== null || text.length > limit || (isInvite && !text);
    return (
      <section className="space-y-3 rounded-2xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] p-3">
        <p className="text-sm font-semibold">
          {review.kind === "invite"
            ? "هذه الرسالة ستصل إلى العميلة"
            : review.kind === "visit"
              ? `تسجيل زيارة: ${addedLabel(review.added)}`
              : `تسليم المكافأة: ${review.rewardText}`}
        </p>
        {isInvite ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src="/api/loyalty/invite-image"
            alt="صورة الدعوة: شعار كيارا سبا وأختام البطاقة"
            className="aspect-[3/2] w-full rounded-xl border bg-[#faf6ee] object-cover"
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            {data.card.inWallet
              ? "يصلها هذا الإشعار على شاشة القفل من Apple Wallet. عدّليه إن أردتِ."
              : "لم تضف بطاقتها إلى Apple Wallet، فلن يصلها إشعار على شاشة القفل. يظهر النص في صفحة بطاقتها."}
          </p>
        )}
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={isInvite ? 9 : 3}
          aria-label="نص الرسالة"
          className="w-full resize-none rounded-xl border bg-[var(--background)] p-3 text-sm leading-6 outline-none focus:border-[var(--brand)]"
        />
        {text.length > limit ? (
          <p className="text-xs text-red-600">
            النص أطول من المسموح: {ar(text.length)} / {ar(limit)}
          </p>
        ) : null}
        {!isInvite && data.card.inWallet && text ? <LockScreenPreview text={text} /> : null}
        {!isInvite && offerChat ? (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={alsoInChat}
              onChange={(event) => setAlsoInChat(event.target.checked)}
              className="size-4 accent-[var(--brand)]"
            />
            إرسال النص نفسه كرسالة في المحادثة
          </label>
        ) : null}
        {viaChat ? (
          <div className="rounded-xl border border-dashed bg-[var(--background)] p-2 text-xs">
            <p className="text-muted-foreground">
              {chat?.linkAsButton
                ? "يُضاف تلقائياً تحت الرسالة: زر يفتح بطاقتها"
                : "يُضاف تلقائياً في نهاية الرسالة: رابط بطاقتها، تضغط عليه لفتحها"}
            </p>
            {chat?.linkAsButton ? (
              <p className="mt-2 rounded-lg border py-2 text-center text-sm font-semibold text-sky-600">
                {isInvite ? LOYALTY_BUTTON_INVITE : LOYALTY_BUTTON_UPDATE}
              </p>
            ) : null}
            <p dir="ltr" className="mt-1 break-all text-left text-[var(--brand)]">
              {data.card.link}
            </p>
          </div>
        ) : null}
        {!isInvite && !text ? (
          <p className="text-xs text-muted-foreground">بدون نص: تتحدث البطاقة ولا يصلها إشعار.</p>
        ) : null}
        <div className="flex gap-2">
          <Button
            className="flex-1"
            disabled={blocked}
            onClick={() => void (review.kind === "invite" ? confirmInvite() : confirmChange(review))}
          >
            {busy ? <Loader2 className="animate-spin" data-icon="inline-start" /> : null}
            {review.kind === "invite"
              ? "إرسال الآن"
              : review.kind === "visit"
                ? "تأكيد تسجيل الزيارة"
                : "تأكيد تسليم المكافأة"}
          </Button>
          <Button variant="outline" disabled={busy !== null} onClick={() => {
              setReview(null);
              if (review.kind === "visit") setPicking(true);
            }}>
            رجوع
          </Button>
        </div>
        {feedback}
      </section>
    );
  }

  const card = data.card;
  const giveable = card.tracks
    .map((track) => {
      const held = card.held.find((reward) => reward.track === track.key);
      return held ?? (track.ready ? { track: track.key, rewardText: track.rewardText } : null);
    })
    .filter((reward) => reward !== null);

  return (
    <section className="space-y-3 rounded-2xl border p-3">
      {header}

      <div className="rounded-xl bg-[#faf6ee] p-3 text-[#11361d] ring-1 ring-[#d5c09a]">
        <div className="flex items-baseline justify-between text-xs">
          <span className="text-[#9a7b48]">{card.cardTitle}</span>
          {card.welcome ? (
            <span className="rounded-full bg-[#11361d] px-2 py-0.5 font-semibold text-[#f1e2c4]">
              خصم {ar(card.welcome.percent)}٪ حتى {arDate(card.welcome.until)}
            </span>
          ) : null}
        </div>
        {card.tracks.map((track) => (
          <div key={track.key} className="mt-3">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold">{track.title}</span>
              <span className="text-sm font-semibold tabular-nums">
                {ar(track.stamps)} / {ar(track.required)}
              </span>
            </div>
            <ol className="mt-1 flex flex-wrap gap-1.5" aria-hidden>
              {Array.from({ length: track.required + 1 }, (_, i) => {
                const free = i === track.required;
                const on = free ? track.ready : i < track.stamps;
                return (
                  <li
                    key={i}
                    className={cn(
                      "flex size-7 items-center justify-center rounded-full text-xs font-bold",
                      on ? "bg-[#11361d] text-[#d5c09a]" : "border border-dashed border-[#d5c09a] bg-white text-[#d5c09a]",
                    )}
                  >
                    {free ? "★" : on ? "✓" : ""}
                  </li>
                );
              })}
            </ol>
            <p className={cn("mt-1 text-xs", track.ready ? "font-semibold" : "text-[#9a7b48]")}>
              {trackLine(track)}
            </p>
          </div>
        ))}
      </div>

      {card.held.map((reward) => (
        <p key={reward.id} className="rounded-xl bg-[#11361d] px-3 py-2 text-xs font-semibold text-[#f1e2c4]">
          طلبت مكافأتها: {reward.rewardText}
          {reward.until ? ` (حتى ${arDate(reward.until)})` : ""}. سلّميها في الزيارة القادمة.
        </p>
      ))}
      {program}
      {feedback}

      <div className="grid grid-cols-2 gap-2">
        <Button
          size="sm"
          onClick={() => {
            setDone(null);
            setError(null);
            setConfirming(null);
            setPicking(true);
          }}
          disabled={busy !== null}
          className="col-span-2"
        >
          <Plus data-icon="inline-start" />
          تسجيل زيارة
        </Button>
        {giveable.map((reward) => (
          <Button
            key={reward.track}
            size="sm"
            variant="secondary"
            onClick={() =>
              openReview(
                { kind: "reward_redeemed", track: reward.track, rewardText: reward.rewardText },
                data,
              )
            }
            disabled={busy !== null}
            className="col-span-2"
          >
            <Gift data-icon="inline-start" />
            تسليم المكافأة: {reward.rewardText}
          </Button>
        ))}
        {inviteButton}
        <Button
          size="sm"
          variant={confirming === "visit_undo" ? "destructive" : "outline"}
          onClick={() => void undo()}
          disabled={busy !== null || !card.canUndo}
        >
          <Undo2 data-icon="inline-start" />
          {confirming === "visit_undo" ? "تأكيد الإلغاء" : "إلغاء آخر زيارة"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setShowQr((v) => !v)}>
          <QrCode data-icon="inline-start" />
          {showQr ? "إخفاء الرمز" : "رمز QR"}
        </Button>
        <Button size="sm" variant="outline" onClick={copyLink}>
          <Copy data-icon="inline-start" />
          {copied ? "تم النسخ" : "نسخ الرابط"}
        </Button>
        <Button size="sm" variant="outline" asChild>
          <a href={card.link} target="_blank" rel="noreferrer">
            <ExternalLink data-icon="inline-start" />
            فتح البطاقة
          </a>
        </Button>
      </div>

      {showQr ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border bg-white p-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={card.qrUrl} alt="رمز بطاقة الولاء" className="size-48" />
          <p className="text-center text-xs text-muted-foreground">
            تفتح العميلة كاميرا جوالها على الرمز
            {data.walletReady ? " ثم «إضافة إلى Apple Wallet»." : "."}
          </p>
        </div>
      ) : null}

      {!data.walletReady ? (
        <p className="rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
          Apple Wallet لم يُفعّل بعد — البطاقة تعمل كصفحة ويب حتى تُضاف شهادة Apple.
        </p>
      ) : null}

      <dl className="grid grid-cols-2 gap-1 text-xs text-muted-foreground">
        <dt>مجموع الزيارات</dt>
        <dd className="text-[var(--foreground)]">{ar(card.lifetimeVisits)}</dd>
        <dt>مكافآت مستخدمة</dt>
        <dd className="text-[var(--foreground)]">{ar(card.rewardsRedeemed)}</dd>
      </dl>

      {isAdmin ? (
        showComposer ? (
          <LoyaltyMessageComposer
            cardId={card.id}
            audienceLabel={card.customerName ?? card.customerPhone}
            onSent={() => setShowComposer(false)}
          />
        ) : (
          <Button size="sm" variant="ghost" className="w-full" onClick={() => setShowComposer(true)}>
            إرسال إشعار على بطاقتها
          </Button>
        )
      ) : null}

      {data.events.length ? (
        <ul className="space-y-1 border-t pt-2 text-[11px] text-muted-foreground">
          {data.events.slice(0, 6).map((event) => (
            <li key={event.id} className="flex justify-between gap-2">
              <span>
                {event.label}
                {event.actorName ? ` · ${event.actorName}` : ""}
              </span>
              <span className="shrink-0 tabular-nums">{WHEN.format(new Date(event.createdAt))}</span>
            </li>
          ))}
        </ul>
      ) : null}

    </section>
  );
}

const addedLabel = (added: Record<LoyaltyTrack, number>) =>
  (["services", "massage"] as const)
    .filter((track) => added[track] > 0)
    .map((track) => trackCount(track, added[track]))
    .join(" و");

/**
 * Step one of «تسجيل زيارة»: her bookings from Rekaz, the paid ones ticked, and
 * the two totals they come to. The totals can be changed by hand, for a visit
 * Rekaz does not know about or a service that should count differently.
 */
function VisitPicker({
  data,
  onBack,
  onNext,
}: {
  data: LoyaltyPanelData;
  onBack: () => void;
  onNext: (added: Record<LoyaltyTrack, number>, bookings: string[]) => void;
}) {
  const [picked, setPicked] = useState(
    () => new Set(data.bookings.filter((booking) => booking.suggested).map((booking) => booking.id)),
  );
  const [added, setAdded] = useState(() => bookingTotals(data.bookings, picked));

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
    setAdded(bookingTotals(data.bookings, next));
  };
  const step = (track: LoyaltyTrack, by: number) =>
    setAdded((prev) => ({
      ...prev,
      [track]: Math.min(LOYALTY_VISIT_MAX, Math.max(0, prev[track] + by)),
    }));

  return (
    <>
      <p className="text-sm font-semibold">ما الخدمات التي أخذتها؟</p>
      {data.bookings.length ? (
        <ul className="space-y-1">
          {data.bookings.map((booking) => (
            <li key={booking.id}>
              <label className="flex cursor-pointer items-center gap-2 rounded-xl border bg-[var(--background)] p-2 text-sm">
                <input
                  type="checkbox"
                  checked={picked.has(booking.id)}
                  onChange={() => toggle(booking.id)}
                  className="size-4 accent-[var(--brand)]"
                />
                <span className="min-w-0 flex-1">
                  <span className="block">
                    {booking.service}
                    {booking.quantity > 1 ? ` × ${ar(booking.quantity)}` : ""}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {arDate(booking.at)} · {booking.paid ? "مدفوع" : "غير مدفوع بالكامل"}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          لا توجد لها حجوزات جديدة في ركاز منذ إنشاء البطاقة. حددي العدد يدوياً.
        </p>
      )}
      {(["services", "massage"] as const).map((track) => (
        <div key={track} className="flex items-center justify-between text-sm">
          <span>{track === "services" ? "أختام الخدمات" : "أختام المساج"}</span>
          <span className="flex items-center gap-3">
            <Button size="sm" variant="outline" aria-label="إنقاص" disabled={added[track] === 0} onClick={() => step(track, -1)}>
              −
            </Button>
            <span className="w-5 text-center font-semibold tabular-nums">{ar(added[track])}</span>
            <Button size="sm" variant="outline" aria-label="زيادة" disabled={added[track] >= LOYALTY_VISIT_MAX} onClick={() => step(track, 1)}>
              +
            </Button>
          </span>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          className="flex-1"
          disabled={added.services + added.massage === 0}
          onClick={() => onNext(added, [...picked])}
        >
          التالي: نص الإشعار
        </Button>
        <Button variant="outline" onClick={onBack}>
          رجوع
        </Button>
      </div>
    </>
  );
}
