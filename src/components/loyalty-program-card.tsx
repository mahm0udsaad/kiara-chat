"use client";

import { useCallback, useState } from "react";
import { Check, Loader2, WalletCards } from "lucide-react";
import { LoyaltyMessageComposer } from "@/components/loyalty-message-composer";
import type { LoyaltySettings } from "@/lib/loyalty-types";

/**
 * «برنامج الولاء» in settings — the owner's controls: the welcome discount, how
 * many services and massage sessions earn a free one, the card's name, and
 * messages to every card holder's lock screen. Visits themselves are recorded
 * from each customer's profile or chat.
 */

interface Overview {
  cards: number;
  inWallet: number;
  rewardsReady: number;
  visits: number;
  rewardsRedeemed: number;
  recentMessages: { id: string; body: string; sentAt: string; cards: number; devices: number; toOne: boolean }[];
}

const ar = (n: number) => n.toLocaleString("ar-EG");
const DAY = new Intl.DateTimeFormat("ar-EG", { timeZone: "Asia/Riyadh", day: "numeric", month: "short" });

export function LoyaltyProgramCard({
  initial,
  overview: initialOverview,
  walletReady,
}: {
  initial: LoyaltySettings;
  overview: Overview | null;
  walletReady: boolean;
}) {
  const [settings, setSettings] = useState(initial);
  const [overview, setOverview] = useState(initialOverview);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = useCallback((next: Partial<LoyaltySettings>) => {
    setSettings((prev) => ({ ...prev, ...next }));
    setSaved(false);
  }, []);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/loyalty/program", { cache: "no-store" });
    if (res.ok) setOverview((await res.json()).overview);
  }, []);

  const save = useCallback(async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const res = await fetch("/api/loyalty/program", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "تعذّر الحفظ");
        return;
      }
      setSettings(data.settings);
      setOverview(data.overview);
      setSaved(true);
    } catch {
      setError("تعذّر الحفظ");
    } finally {
      setSaving(false);
    }
  }, [settings]);

  const field = "w-full rounded-xl border bg-[var(--background)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)]";
  const number = (
    key: "welcomePercent" | "welcomeDays" | "servicesRequired" | "servicesRewardDays" | "massageRequired" | "massageRewardDays",
    label: string,
    min: number,
    max: number,
  ) => (
    <label className="flex flex-col justify-between gap-1">
      <span className="text-xs font-medium">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={settings[key]}
        onChange={(e) => patch({ [key]: Number(e.target.value) })}
        className={field}
      />
    </label>
  );
  const reward = (key: "servicesReward" | "massageReward") => (
    <label className="block space-y-1">
      <span className="text-xs font-medium">المجانية</span>
      <input
        value={settings[key]}
        maxLength={40}
        onChange={(e) => patch({ [key]: e.target.value })}
        className={field}
      />
    </label>
  );

  return (
    <section className="mt-6 space-y-4 rounded-2xl border bg-[var(--surface)] p-4">
      <div className="flex items-center gap-2">
        <WalletCards size={18} className="text-[var(--brand)]" aria-hidden="true" />
        <h2 className="font-semibold text-[var(--foreground)]">برنامج الولاء</h2>
      </div>

      <p className="text-sm text-muted-foreground">
        بطاقة تضيفها العميلة إلى Apple Wallet من رابطها أو رمز QR. عند تسجيل زيارتها تظهر
        خدماتها من ركاز، والفريق يؤكدها، فتُضاف أختامها إلى صف الخدمات أو صف المساج.
      </p>

      {!walletReady ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">
          Apple Wallet لم يُفعّل بعد: تحتاج شهادة Pass Type ID من حساب Apple Developer.
          إلى أن تُضاف، تعمل البطاقة كصفحة ويب وتصل الرسائل إليها فقط.
        </p>
      ) : null}

      {overview ? (
        <div className="grid grid-cols-3 gap-2 text-center">
          {[
            ["البطاقات", overview.cards],
            ["في Wallet", overview.inWallet],
            ["مكافآت جاهزة", overview.rewardsReady],
            ["زيارات مسجلة", overview.visits],
            ["مكافآت مستخدمة", overview.rewardsRedeemed],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-xl bg-[var(--background)] p-2">
              <p className="text-base font-semibold tabular-nums">{ar(value as number)}</p>
              <p className="text-[11px] text-muted-foreground">{label}</p>
            </div>
          ))}
        </div>
      ) : null}

      <label className="flex cursor-pointer items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-[var(--foreground)]">تشغيل البرنامج</span>
          <span className="block text-xs text-muted-foreground">
            الإيقاف يمنع إنشاء بطاقات جديدة؛ البطاقات الحالية تبقى بأختامها.
          </span>
        </span>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(e) => patch({ enabled: e.target.checked })}
          className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]"
        />
      </label>

      <fieldset className="space-y-2 rounded-xl border p-3">
        <legend className="px-1 text-sm font-semibold">خصم الترحيب</legend>
        <div className="grid grid-cols-2 gap-3">
          {number("welcomePercent", "النسبة ٪ (٠ = بدون)", 0, 90)}
          {number("welcomeDays", "المدة بالأيام من التسجيل", 1, 365)}
        </div>
      </fieldset>

      <fieldset className="space-y-2 rounded-xl border p-3">
        <legend className="px-1 text-sm font-semibold">الخدمات</legend>
        <div className="grid grid-cols-2 gap-3">
          {number("servicesRequired", "خدمات مدفوعة قبل المجانية", 2, 12)}
          {number("servicesRewardDays", "أيام استخدام المكافأة (٠ = بدون حد)", 0, 365)}
        </div>
        {reward("servicesReward")}
      </fieldset>

      <fieldset className="space-y-2 rounded-xl border p-3">
        <legend className="px-1 text-sm font-semibold">المساج</legend>
        <div className="grid grid-cols-2 gap-3">
          {number("massageRequired", "جلسات مدفوعة قبل المجانية", 2, 12)}
          {number("massageRewardDays", "أيام استخدام المكافأة (٠ = بدون حد)", 0, 365)}
        </div>
        {reward("massageReward")}
      </fieldset>

      <label className="block space-y-1">
        <span className="text-xs font-medium">اسم البطاقة</span>
        <input
          value={settings.cardTitle}
          maxLength={40}
          onChange={(e) => patch({ cardTitle: e.target.value })}
          className={field}
        />
      </label>

      <label className="block space-y-1">
        <span className="text-xs font-medium">الشروط (اختياري، تظهر خلف البطاقة)</span>
        <textarea
          value={settings.terms}
          rows={2}
          maxLength={600}
          onChange={(e) => patch({ terms: e.target.value })}
          className={field + " resize-none"}
        />
      </label>

      <p className="text-xs text-muted-foreground">
        الحفظ يحدّث كل البطاقات المضافة إلى Wallet. تغيير الأعداد لا يمسح أختام أحد، وخصم الترحيب الجديد للبطاقات الجديدة فقط.
      </p>

      <div className="flex items-center justify-end gap-2">
        {saved ? (
          <span className="flex items-center gap-1 text-sm text-emerald-700">
            <Check size={14} /> تم الحفظ
          </span>
        ) : null}
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--brand)] px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : null}
          حفظ
        </button>
      </div>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <div className="space-y-2 border-t pt-4">
        <h3 className="text-sm font-semibold">إشعار لكل حاملات البطاقة</h3>
        <p className="text-xs text-muted-foreground">
          يظهر على شاشة القفل لمن أضافت البطاقة إلى Apple Wallet، وفي صفحة البطاقة للجميع.
          لا يمر عبر واتساب ولا يُحتسب كرسالة.
        </p>
        <LoyaltyMessageComposer
          audienceLabel={`كل البطاقات (${ar(overview?.cards ?? 0)})`}
          onSent={refresh}
        />
        {overview?.recentMessages.length ? (
          <ul className="space-y-1 pt-1 text-xs text-muted-foreground">
            {overview.recentMessages.map((message) => (
              <li key={message.id} className="flex justify-between gap-3">
                <span className="truncate">{message.body}</span>
                <span className="shrink-0">
                  {message.toOne ? "بطاقة واحدة" : `${ar(message.cards)} بطاقة`} · {DAY.format(new Date(message.sentAt))}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
