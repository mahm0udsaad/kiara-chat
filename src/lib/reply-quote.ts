import type { MediaSlot } from "@/lib/types";

/**
 * `metadata.reply_to`: the message a reply answers. Written by the Meta and
 * OpenWA webhooks and by staff replies. The phone app shows it the same way;
 * keep `apps/mobile/lib/reply-quote.ts` in step.
 */
export type ReplyTo = {
  /** The original's WhatsApp id, when the reply came in from WhatsApp. */
  external_id?: string | null;
  /** The original's row in Kiara; null when Kiara never stored it. */
  message_id?: string | null;
  role?: string | null;
  /** Who wrote it, where "العميلة" would be wrong (groups, field-team chats). */
  sender_name?: string | null;
  message_type?: string | null;
  text?: string | null;
  media?: MediaSlot[];
};

const MEDIA_LABELS: Record<string, { icon: string; name: string }> = {
  image: { icon: "📷", name: "صورة" },
  video: { icon: "🎥", name: "فيديو" },
  voice: { icon: "🎤", name: "رسالة صوتية" },
  audio: { icon: "🎤", name: "مقطع صوتي" },
  document: { icon: "📄", name: "ملف" },
  file: { icon: "📄", name: "ملف" },
  sticker: { icon: "🏷️", name: "ملصق" },
};

const NOTICE_LABELS: Record<string, string> = {
  location: "📍 موقع",
  contacts: "👤 جهة اتصال",
};

export const REPLY_UNAVAILABLE = "الرسالة الأصلية غير متاحة";

/** Who wrote the original. */
export function replyQuoteAuthor(replyTo: ReplyTo): string {
  if (replyTo.role && replyTo.role !== "customer") return "كيارا";
  return replyTo.sender_name?.trim() || (replyTo.role ? "العميلة" : "رسالة سابقة");
}

/** The original's text, or what kind of media it was, or that it is missing. */
export function replyQuoteText(replyTo: ReplyTo): string {
  const text = replyTo.text?.trim();
  const type = replyTo.message_type ?? "";
  const media = MEDIA_LABELS[type];
  if (media) return `${media.icon} ${text || media.name}`;
  return text || NOTICE_LABELS[type] || REPLY_UNAVAILABLE;
}

/** The picture to show beside the quote: the quoted image, or a preview frame. */
export function replyQuoteImagePath(replyTo: ReplyTo): string | null {
  const slot = Array.isArray(replyTo.media) ? replyTo.media[0] : null;
  return slot?.storage_path && slot.content_type?.startsWith("image/")
    ? slot.storage_path
    : null;
}

/** Could the original have a picture? Plain text never does, so nothing to look up. */
export function replyMayHaveMedia(replyTo: ReplyTo): boolean {
  return !replyTo.message_type || replyTo.message_type in MEDIA_LABELS;
}
