import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import type { ReplyTo } from "@/lib/reply-quote";
import type { OutboundQuote, TransportProvider } from "@/lib/transport/types";

const MAX_QUOTE_TEXT = 300;
/** Matches the engine's own limit. */
const MAX_NATIVE_QUOTE_TEXT = 1000;

/** Quoted text as stored: trimmed, and cut to what a quote can show. */
export function clipQuote(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  return text.length > MAX_QUOTE_TEXT ? `${text.slice(0, MAX_QUOTE_TEXT)}…` : text;
}

type OriginalRow = {
  id: string;
  role: string;
  content: string | null;
  message_type: string;
  metadata: unknown;
};

/** A stored message, as the quote shown above a reply to it. */
function quoteOfRow(row: OriginalRow): ReplyTo {
  const metadata = row.metadata as
    | { media?: ReplyTo["media"]; participant_name?: unknown }
    | null
    | undefined;
  // In a group the original carries its own speaker.
  const speaker =
    typeof metadata?.participant_name === "string" ? metadata.participant_name.trim() : "";
  return {
    message_id: row.id,
    role: row.role,
    message_type: row.message_type,
    text: clipQuote(row.content),
    ...(speaker ? { sender_name: speaker } : {}),
    ...(Array.isArray(metadata?.media) && metadata.media.length
      ? { media: metadata.media }
      : {}),
  };
}

/**
 * What a swipe-reply was answering, for `metadata.reply_to`. Shared by the
 * Meta and OpenWA webhooks.
 *
 * WhatsApp names the original by id, so the quote is resolved here and frozen
 * on the row: a customer who answers "هذا" to one of two offers is unreadable
 * without it, and staff were confirming the wrong option. An original Kiara
 * never stored (older, or sent from another device) keeps its id, with
 * `message_id` and everything else null.
 *
 * Matched by id inside the same conversation only, never by text or time.
 * `account` also limits the match to one OpenWA number, as edits and echoes
 * are.
 */
export async function resolveReplyTo(
  conversationId: string,
  quotedId: string,
  account?: string,
): Promise<ReplyTo> {
  let query = getAdminSupabaseClient()
    .from("messages")
    .select("id, role, content, message_type, metadata")
    .eq("conversation_id", conversationId)
    .eq("external_message_sid", quotedId);
  if (account) query = query.or(`sender_account.is.null,sender_account.eq.${account}`);
  const { data } = await query.maybeSingle();

  return {
    external_id: quotedId,
    ...(data
      ? quoteOfRow(data as OriginalRow)
      : { message_id: null, role: null, message_type: null, text: null }),
  };
}

/** The message an employee chose to reply to. */
export type ReplyTarget = {
  /** The quote Kiara stores and shows above the reply. */
  replyTo: ReplyTo;
  /** The original's WhatsApp id; null if it never reached WhatsApp. */
  externalId: string | null;
  /** The number it went through, where recorded. */
  senderAccount: string | null;
  /** Its full text, for the quote WhatsApp itself shows. */
  text: string;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Look up the message an employee is replying to, for the web and phone reply
 * routes. The id comes from the client, so it only ever matches inside the
 * conversation the caller was already allowed to reply in. Anything wrong
 * with it costs the quote, never the reply.
 */
export async function loadReplyTarget(
  conversationId: string,
  messageId: unknown,
): Promise<ReplyTarget | null> {
  if (typeof messageId !== "string" || !UUID.test(messageId)) return null;
  try {
    const { data, error } = await getAdminSupabaseClient()
      .from("messages")
      .select("id, role, content, message_type, metadata, external_message_sid, sender_account")
      .eq("id", messageId)
      .eq("conversation_id", conversationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      replyTo: quoteOfRow(data as OriginalRow),
      externalId: (data.external_message_sid as string | null) ?? null,
      senderAccount: (data.sender_account as string | null) ?? null,
      text: ((data.content as string | null) ?? "").trim(),
    };
  } catch (error) {
    console.warn("[reply] quoted message lookup failed", error);
    return null;
  }
}

/**
 * The quote to ask WhatsApp for, or null to send the reply without one.
 *
 * A WhatsApp id means something only on the number it was sent through. Meta's
 * ids always start with `wamid.`, which also identifies Meta messages that
 * have no `sender_account`. A linked-device id with no recorded number could
 * belong to either OpenWA number, so it is not used.
 */
export function nativeQuoteFor(
  target: ReplyTarget | null | undefined,
  route: { senderId: string; provider: TransportProvider },
): OutboundQuote | null {
  const id = target?.externalId;
  // WhatsApp has no reply to a reaction.
  if (!target || !id || target.replyTo.message_type === "reaction") return null;
  const isMetaId = id.startsWith("wamid.");
  const sameNumber =
    route.provider === "meta"
      ? isMetaId
      : route.provider === "openwa" && !isMetaId && target.senderAccount === route.senderId;
  if (!sameNumber) return null;
  return {
    waMessageId: id,
    fromMe: target.replyTo.role !== "customer",
    messageType: target.replyTo.message_type ?? "text",
    body: target.text.slice(0, MAX_NATIVE_QUOTE_TEXT),
    filename: target.replyTo.media?.[0]?.original_filename ?? null,
  };
}
