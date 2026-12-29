"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { LoyaltyTrack } from "@/lib/loyalty-types";

/**
 * The two things a customer can do on her card page: add it to Wallet and
 * claim a finished reward.
 */

/** Browsers inside other apps cannot open a pass; they get the button only. */
const IN_APP = /Instagram|FBAN|FBAV|Snapchat|TikTok|musical_ly/i;

/**
 * «إضافة إلى Apple Wallet». On an iPhone that has not added the card yet, the
 * Wallet sheet opens by itself once, so the link in the chat is one tap from
 * the «Add» button. The button stays for when she dismisses it.
 */
export function AddToWallet({ passUrl, autoOpen }: { passUrl: string; autoOpen: boolean }) {
  const opened = useRef(false);
  useEffect(() => {
    if (!autoOpen || opened.current) return;
    if (!/iPhone|iPod|iPad/.test(navigator.userAgent) || IN_APP.test(navigator.userAgent)) return;
    const key = `wallet-opened:${passUrl}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      // Storage is off: opening again after a reload is harmless.
    }
    opened.current = true;
    window.location.assign(passUrl);
  }, [autoOpen, passUrl]);

  return (
    <a
      href={passUrl}
      className="flex h-14 items-center justify-center gap-3 rounded-2xl bg-black text-base font-semibold text-white active:opacity-80"
    >
      <WalletGlyph />
      إضافة إلى Apple Wallet
    </a>
  );
}

export function ClaimReward({
  token,
  track,
  stamps,
  rewardText,
  label,
}: {
  token: string;
  track: LoyaltyTrack;
  /** The count on this page, so a second tap cannot claim twice. */
  stamps: number;
  rewardText: string;
  label: string;
}) {
  const router = useRouter();
  const [step, setStep] = useState<"idle" | "confirm" | "busy">("idle");
  const [error, setError] = useState<string | null>(null);

  const claim = async () => {
    setStep("busy");
    setError(null);
    try {
      const res = await fetch(`/api/loyalty/claim/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track, stamps }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data?.error?.message ?? "تعذّر طلب المكافأة، حاولي مرة أخرى");
      }
      // Either way the card may have changed (claimed on another tab).
      router.refresh();
    } catch {
      setError("تعذّر طلب المكافأة، تأكدي من الاتصال وحاولي مرة أخرى");
    }
    setStep("idle");
  };

  return (
    <div className="space-y-2">
      {step === "idle" ? (
        <button
          type="button"
          onClick={() => setStep("confirm")}
          className="h-14 w-full rounded-2xl bg-[#11361d] text-lg font-bold text-[#f1e2c4] shadow-lg shadow-[#11361d]/20 active:opacity-80"
        >
          {label}
        </button>
      ) : (
        <div className="rounded-2xl bg-[#faf6ee] p-4 ring-1 ring-[#d5c09a]">
          <p className="text-sm leading-6">
            نحجز لك <strong>{rewardText}</strong> مجاناً وتبدأ أختام هذا الصف من جديد.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={claim}
              disabled={step === "busy"}
              className="h-12 flex-1 rounded-xl bg-[#11361d] font-semibold text-[#f1e2c4] disabled:opacity-60"
            >
              {step === "busy" ? "جارٍ الحجز…" : "نعم، احجزيها لي"}
            </button>
            <button
              type="button"
              onClick={() => setStep("idle")}
              disabled={step === "busy"}
              className="h-12 rounded-xl px-5 text-[#7d6238] ring-1 ring-[#d5c09a]"
            >
              لاحقاً
            </button>
          </div>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-center text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function WalletGlyph() {
  return (
    <svg width="26" height="20" viewBox="0 0 26 20" aria-hidden>
      <rect x="1" y="1" width="24" height="18" rx="4" fill="#fff" />
      <rect x="1" y="4" width="24" height="4" fill="#ff9f0a" />
      <rect x="1" y="8" width="24" height="4" fill="#34c759" />
      <rect x="1" y="12" width="24" height="4" fill="#0a84ff" />
    </svg>
  );
}
