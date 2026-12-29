"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import type { LoyaltyTrack } from "@/lib/loyalty-types";
import { canOpenPass } from "@/lib/wallet-browser";

/**
 * The two things a customer can do on her card page: add it to Wallet and
 * claim a finished reward.
 */

const never = () => () => {};

/** How long to watch for the card reaching Wallet after the sheet opens. */
const WATCH_MS = 90_000;

/**
 * «إضافة إلى Apple Wallet», and «تمت الإضافة» once it is there. On an iPhone
 * that has not added the card yet, the Wallet sheet opens by itself once, so
 * the link in the chat is one tap from the «Add» button.
 *
 * The browser never says whether she tapped «Add». Her phone tells our server
 * when it has the card, so the page asks the server while the sheet is up.
 */
export function AddToWallet({
  passUrl,
  autoOpen,
  inWallet,
  canOpenWallet,
  inAppBrowser,
}: {
  passUrl: string;
  autoOpen: boolean;
  inWallet: boolean;
  /** Only an iPhone has a Wallet app to go to. */
  canOpenWallet: boolean;
  /** The server's guess from the request; the page corrects it once running. */
  inAppBrowser: boolean;
}) {
  const router = useRouter();
  const opened = useRef(false);
  const [watching, setWatching] = useState(false);
  const passOpens = useSyncExternalStore(
    never,
    () => canOpenPass(navigator),
    () => !inAppBrowser,
  );

  useEffect(() => {
    if (!autoOpen || opened.current) return;
    if (!/iPhone|iPod|iPad/.test(navigator.userAgent) || !canOpenPass(navigator)) return;
    const open = () => {
      if (opened.current) return;
      opened.current = true;
      const key = `wallet-opened:${passUrl}`;
      try {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, "1");
      } catch {
        // Storage is off: opening again after a reload is harmless.
      }
      setWatching(true);
      window.location.assign(passUrl);
    };
    // Leaving for the pass cancels whatever is still loading, so wait for it.
    if (document.readyState === "complete") {
      const timer = setTimeout(open, 0);
      return () => clearTimeout(timer);
    }
    window.addEventListener("load", open, { once: true });
    return () => window.removeEventListener("load", open);
  }, [autoOpen, passUrl]);

  useEffect(() => {
    if (!watching || inWallet) return;
    const refresh = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const poll = setInterval(refresh, 2500);
    const stop = setTimeout(() => clearInterval(poll), WATCH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(poll);
      clearTimeout(stop);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [watching, inWallet, router]);

  return (
    <div role="status">
      {inWallet ? (
        <div className="rounded-2xl bg-[#faf6ee] p-5 text-center ring-1 ring-[#d5c09a]">
          <p className="text-lg font-bold">تمت إضافة البطاقة إلى محفظتك ✓</p>
          <p className="mt-1 text-sm leading-6 text-[#11361d]/80">
            ستصلك أختامك ومكافآتك على شاشة جوالك.
          </p>
          {canOpenWallet && passOpens ? (
            <a
              href="shoebox://"
              className="mt-4 flex h-14 items-center justify-center gap-3 rounded-2xl bg-black text-base font-semibold text-white active:opacity-80"
            >
              <WalletGlyph />
              اذهبي إلى محفظتك
            </a>
          ) : null}
          {passOpens ? <a
            href={passUrl}
            className="mt-2 inline-flex min-h-11 items-center px-4 text-sm text-[#7d6238] underline underline-offset-4"
          >
            إضافتها إلى جهاز آخر
          </a> : null}
        </div>
      ) : !passOpens ? (
        <OpenInSafari onOpen={() => setWatching(true)} />
      ) : (
        <a
          href={passUrl}
          onClick={() => setWatching(true)}
          className="flex h-14 items-center justify-center gap-3 rounded-2xl bg-black text-base font-semibold text-white active:opacity-80"
        >
          <WalletGlyph />
          إضافة إلى Apple Wallet
        </a>
      )}
    </div>
  );
}

/**
 * Inside WhatsApp and the like: the card can only be added from Safari. The
 * button jumps there (the page then opens the Wallet sheet by itself); the
 * steps are for apps that block the jump.
 */
function OpenInSafari({ onOpen }: { onOpen: () => void }) {
  const [copied, setCopied] = useState(false);
  const openSafari = () => {
    onOpen();
    // iOS opens «x-safari-https://…» in Safari.
    window.location.assign(`x-safari-${window.location.href}`);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="rounded-2xl bg-[#faf6ee] p-5 text-center ring-1 ring-[#d5c09a]">
      <button
        type="button"
        onClick={openSafari}
        className="flex h-14 w-full items-center justify-center gap-3 rounded-2xl bg-black text-base font-semibold text-white active:opacity-80"
      >
        <WalletGlyph />
        إضافة إلى Apple Wallet
      </button>
      <p className="mt-3 text-sm leading-6 text-[#11361d]/80">
        ستفتح البطاقة في Safari لإضافتها. إذا لم تفتح، اضغطي زر المشاركة أو ••• في هذه الشاشة ثم
        اختاري «فتح في Safari».
      </p>
      <button
        type="button"
        onClick={copy}
        className="mt-1 min-h-11 px-4 text-sm text-[#7d6238] underline underline-offset-4"
      >
        {copied ? "نُسخ الرابط، ألصقيه في Safari" : "نسخ الرابط"}
      </button>
    </div>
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
