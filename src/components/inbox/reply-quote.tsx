"use client";

import { useEffect, useState } from "react";
import {
  replyQuoteAuthor,
  replyQuoteImagePath,
  replyQuoteText,
  type ReplyTo,
} from "@/lib/reply-quote";
import { cn } from "@/lib/utils";

/** The quoted picture. The quote still reads without it, so a failure shows nothing. */
function QuoteThumbnail({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/media?path=${encodeURIComponent(path)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!cancelled && body?.url) setUrl(body.url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [path]);

  // The box keeps its size while loading, so the thread doesn't jump.
  return (
    <div className="size-14 shrink-0 overflow-hidden rounded-md bg-black/10">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt="الصورة التي تم الرد عليها"
          loading="lazy"
          className="size-full object-cover"
        />
      ) : null}
    </div>
  );
}

/**
 * The message a swipe-reply answers, quoted above it as WhatsApp does. Without
 * it "أبي هذا" under two offers reads as whichever one staff guess.
 */
export function ReplyQuote({
  replyTo,
  isCustomer,
}: {
  replyTo: ReplyTo;
  isCustomer: boolean;
}) {
  const imagePath = replyQuoteImagePath(replyTo);
  return (
    <div
      dir="rtl"
      className={cn(
        "mb-1.5 flex min-w-44 items-center gap-2 rounded-lg border-s-4 px-2 py-1 text-xs",
        // "!" because globals.css sets a border colour on every element, outside
        // any layer, and that beats a plain Tailwind colour.
        isCustomer
          ? "border-[var(--brand)]! bg-slate-100 text-slate-700"
          : "border-white/70! bg-white/15 text-white/90"
      )}
    >
      {imagePath ? <QuoteThumbnail key={imagePath} path={imagePath} /> : null}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">↩︎ ردًا على {replyQuoteAuthor(replyTo)}</p>
        <p className="line-clamp-3 whitespace-pre-wrap break-words">
          {replyQuoteText(replyTo)}
        </p>
      </div>
    </div>
  );
}
