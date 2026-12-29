import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AddToWallet, ClaimReward } from "@/components/loyalty-card-actions";
import {
  appOrigin,
  findCardByToken,
  getLoyaltySettings,
  isInWallet,
  listHeldRewards,
  toProgramView,
  trackViews,
  welcomeOf,
} from "@/lib/loyalty";
import { arDate, arNumber as ar, programLines, trackLine } from "@/lib/loyalty-types";
import type { LoyaltyTrackView } from "@/lib/loyalty-types";
import { logoDataUrl, walletConfigured } from "@/lib/loyalty-wallet";
import { isInAppBrowser } from "@/lib/wallet-browser";
import { DEFAULT_SENDER_ID, loadSenders } from "@/lib/whatsapp-senders";

/**
 * /card/:token — the customer's loyalty card on the web.
 *
 * Opened from the personal link staff send in the chat or the QR the
 * specialist shows. On iPhone it offers «إضافة إلى Apple Wallet»; everyone
 * else (Android included) keeps this page, which always shows the live count.
 * Public: the token is the credential, so the page is never indexed and sends
 * no referrer.
 */
export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  const origin = appOrigin();
  return {
    title: "بطاقة ولاء كيارا",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    // What WhatsApp shows under the link: nothing about her, only the brand.
    ...(origin ? { metadataBase: new URL(origin) } : {}),
    openGraph: {
      title: "بطاقة ولاء كيارا سبا",
      description: "أضيفيها إلى محفظة جوالك وتابعي أختامك",
      images: [{ url: "/api/loyalty/invite-image", width: 1200, height: 800 }],
    },
  };
}

/** Kiara's customer WhatsApp number, digits only, for «احجزي موعد مكافأتك». */
async function whatsappNumber(): Promise<string | null> {
  try {
    const row = (await loadSenders()).find((sender) => sender.id === DEFAULT_SENDER_ID);
    return row?.phone?.replace(/\D/g, "") || null;
  } catch {
    return null;
  }
}

export default async function LoyaltyCardPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const [card, settings] = await Promise.all([findCardByToken(token), getLoyaltySettings()]);
  if (!card) notFound();

  const userAgent = (await headers()).get("user-agent") ?? "";
  const isApple = /iPhone|iPad|iPod|Macintosh/i.test(userAgent);
  const canAddToWallet = walletConfigured();
  const tracks = trackViews(card, settings);
  const ready = tracks.filter((track) => track.ready);
  const welcome = welcomeOf(card);
  const [held, inWallet, logo] = await Promise.all([
    listHeldRewards(card.id),
    isInWallet(card.serial_number),
    logoDataUrl(),
  ]);
  const whatsapp = held.length ? await whatsappNumber() : null;

  return (
    <main className="min-h-dvh bg-[#f3ede2] px-4 py-8 text-[#11361d] [padding-top:max(2rem,env(safe-area-inset-top))]">
      <div className="mx-auto flex max-w-sm flex-col gap-5">
        <section className="relative overflow-hidden rounded-3xl bg-[#faf6ee] shadow-xl shadow-[#11361d]/10 ring-1 ring-[#d5c09a]/60">
          <LeafWatermark />
          <header className="relative flex items-start justify-between px-6 pt-6">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logo} alt="Kiara Spa" className="h-14 w-auto" />
            {welcome ? (
              <div className="rounded-2xl bg-[#11361d] px-4 py-2 text-center text-[#f1e2c4]">
                <p className="text-lg font-bold leading-6">خصم {ar(welcome.percent)}٪</p>
                <p className="text-[11px] text-[#f1e2c4]/80">حتى {arDate(welcome.until)}</p>
              </div>
            ) : null}
          </header>

          <p className="relative px-6 pt-3 text-xs font-medium tracking-wide text-[#9a7b48]">
            {settings.cardTitle}
          </p>

          <div className="relative space-y-5 px-6 py-5">
            {tracks.map((track) => (
              <TrackRow key={track.key} track={track} />
            ))}
          </div>

          {card.customer_name ? (
            <p className="relative border-t border-[#d5c09a]/70 bg-[#f1e8d7] px-6 py-3 text-sm text-[#9a7b48]">
              {card.customer_name}
            </p>
          ) : null}
        </section>

        {ready.map((track) => (
          <ClaimReward
            key={`${track.key}-${track.stamps}`}
            token={card.public_token}
            track={track.key}
            stamps={track.stamps}
            rewardText={track.rewardText}
            label={ready.length > 1 ? `احصلي على مكافأة ${track.title}` : "احصلي على المكافأة"}
          />
        ))}

        {held.length ? (
          <section className="rounded-2xl bg-[#11361d] p-5 text-[#f1e2c4]">
            <p className="text-lg font-bold">مكافأتك محجوزة لك</p>
            <ul className="mt-1 text-sm leading-7 text-[#f1e2c4]/90">
              {held.map((reward) => (
                <li key={reward.id}>
                  {reward.rewardText} مجاناً{reward.until ? `، حتى ${arDate(reward.until)}` : ""}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-sm text-[#f1e2c4]/85">أبرزي هذه الصفحة في زيارتك القادمة.</p>
            {whatsapp ? (
              <a
                href={`https://wa.me/${whatsapp}?text=${encodeURIComponent(`مرحباً، أرغب في حجز موعد لاستخدام مكافأتي: ${held[0].rewardText}`)}`}
                className="mt-4 flex h-12 items-center justify-center rounded-xl bg-[#d5c09a] font-semibold text-[#11361d] active:opacity-80"
              >
                احجزي موعد مكافأتك عبر واتساب
              </a>
            ) : null}
          </section>
        ) : null}

        {canAddToWallet && isApple ? (
          <AddToWallet
            passUrl={`/api/loyalty/pass/${card.public_token}`}
            inWallet={inWallet}
            canOpenWallet={/iPhone|iPod/i.test(userAgent)}
            inAppBrowser={isInAppBrowser(userAgent)}
            autoOpen={!card.wallet_added_at && !ready.length && !held.length}
          />
        ) : null}

        {card.last_message ? (
          <section className="rounded-2xl bg-[#faf6ee] p-5 ring-1 ring-[#d5c09a]/50">
            <p className="text-xs font-semibold text-[#9a7b48]">رسالة من كيارا</p>
            <p className="mt-2 whitespace-pre-line text-sm leading-7 text-[#11361d]">
              {card.last_message}
            </p>
          </section>
        ) : null}

        <section className="rounded-2xl bg-[#faf6ee] p-5 text-sm leading-7 text-[#11361d]/80 ring-1 ring-[#d5c09a]/50">
          <p className="font-semibold text-[#11361d]">مزايا بطاقتك</p>
          <ul className="mt-1 space-y-1">
            {programLines(toProgramView(settings), { welcome }).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="mt-2 text-[#9a7b48]">مجموع زياراتك: {ar(card.lifetime_visits)}</p>
          {!isApple || !canAddToWallet ? (
            <p className="mt-2 text-[#9a7b48]">احفظي هذا الرابط لتتابعي بطاقتك في أي وقت.</p>
          ) : null}
          {settings.terms ? (
            <p className="mt-3 whitespace-pre-line border-t border-[#d5c09a]/60 pt-3 text-xs text-[#9a7b48]">
              {settings.terms}
            </p>
          ) : null}
        </section>
      </div>
    </main>
  );
}

/** One row of stamps, right to left, ending in the free one. */
function TrackRow({ track }: { track: LoyaltyTrackView }) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <p className="text-sm font-bold">{track.title}</p>
        <p className="text-sm font-semibold tabular-nums text-[#9a7b48]">
          {ar(Math.min(track.stamps, track.required))} / {ar(track.required)}
        </p>
      </div>
      <ol
        className="mt-2 grid max-w-full gap-2"
        style={{
          gridTemplateColumns: `repeat(${Math.max(6, Math.ceil((track.required + 1) / (track.required > 7 ? 2 : 1)))}, minmax(0, 1fr))`,
        }}
        aria-hidden
      >
        {Array.from({ length: track.required }, (_, i) => {
          const on = i < track.stamps;
          const Mark = track.key === "massage" ? Stones : Sprig;
          return (
            <li
              key={i}
              className={
                "flex aspect-square items-center justify-center rounded-full " +
                (on ? "bg-[#11361d]" : "border-2 border-dashed border-[#d5c09a] bg-[#fffdf8]")
              }
            >
              <Mark className={"h-3/5 w-3/5 " + (on ? "" : "opacity-35")} />
            </li>
          );
        })}
        <li
          className={
            "flex aspect-square items-center justify-center rounded-full text-xl " +
            (track.ready
              ? "bg-[#d5c09a] text-[#11361d] ring-2 ring-inset ring-[#11361d]/70"
              : "border-[3px] border-[#d5c09a] bg-[#fffdf8] text-[#d5c09a]")
          }
        >
          ★
        </li>
      </ol>
      <p className={"mt-2 text-sm " + (track.ready ? "font-bold" : "text-[#11361d]/80")}>
        {trackLine(track)}
      </p>
    </div>
  );
}

/** Stacked massage stones, the massage row's mark. */
function Stones({ className }: { className?: string }) {
  return (
    <svg viewBox="-50 -50 100 100" className={className} fill="#d5c09a" aria-hidden>
      <ellipse cy="27" rx="42" ry="13" />
      <ellipse rx="32" ry="13" />
      <ellipse cy="-25" rx="21" ry="12" />
    </svg>
  );
}

/** The logo's two-leaf sprig, gold on the green stamp. */
function Sprig({ className }: { className?: string }) {
  return (
    <svg viewBox="-50 -60 100 100" className={className} aria-hidden>
      <g transform="translate(-3 20) rotate(28) scale(50)">
        <path d="M0 0 C 0.42 -0.25 0.42 -0.78 0 -1 C -0.42 -0.78 -0.42 -0.25 0 0 Z" fill="#d5c09a" />
      </g>
      <g transform="translate(-5 20) rotate(-38) scale(33)">
        <path d="M0 0 C 0.42 -0.25 0.42 -0.78 0 -1 C -0.42 -0.78 -0.42 -0.25 0 0 Z" fill="#b9a27a" />
      </g>
    </svg>
  );
}

function LeafWatermark() {
  return (
    <svg
      viewBox="0 0 200 200"
      className="pointer-events-none absolute -bottom-10 -left-8 h-56 w-56 opacity-[0.06]"
      aria-hidden
    >
      <g transform="translate(100 190) rotate(28) scale(170)">
        <path d="M0 0 C 0.42 -0.25 0.42 -0.78 0 -1 C -0.42 -0.78 -0.42 -0.25 0 0 Z" fill="#11361d" />
      </g>
      <g transform="translate(96 190) rotate(-38) scale(110)">
        <path d="M0 0 C 0.42 -0.25 0.42 -0.78 0 -1 C -0.42 -0.78 -0.42 -0.25 0 0 Z" fill="#11361d" />
      </g>
    </svg>
  );
}
