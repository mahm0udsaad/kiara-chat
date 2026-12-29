/** Shared transport contracts; OpenWA temporarily carries inbox traffic. */
export type TransportProvider = "openwa" | "twilio" | "meta";

export interface SendResult {
  providerMessageId: string;
}

export interface OutboundMedia {
  /** Raw bytes, as the caller has them before anything is stored. */
  base64: string;
  contentType: string;
  filename?: string;
  caption?: string;
  /**
   * Send audio as a WhatsApp voice note rather than an audio file. Honoured
   * only by the linked device: the Business Platform exposes
   * no PTT flag, so Business Platform audio arrives as a file.
   */
  ptt?: boolean;
  /**
   * Bucket path for media already stored in `whatsapp-media`. Twilio fetches
   * outbound media from a URL rather than accepting bytes, so its adapter signs
   * this path — which makes it required in practice, not optional.
   */
  storagePath?: string | null;
  link?: MessageLink;
}

/**
 * The link a message ends with. The text always carries the URL as its last
 * line, so any transport delivers a tappable link; the Business Platform shows
 * it as a button instead, with the address left out of the text.
 */
export interface MessageLink {
  /** Button wording, at most 20 characters. */
  label: string;
  url: string;
}

/** One value for a template's positional variables, keyed "1", "2", … */
export type TemplateVariables = Record<string, string>;

/**
 * Which of Kiara's own numbers a send goes out from.
 *
 * Passed per send rather than read from configuration, because the right answer
 * is already known: it is the number the customer actually wrote to, which the
 * provider told us on the way in and which is stored on the conversation. An
 * environment variable can drift from reality; the inbound message cannot.
 */
export interface SendOptions {
  from?: string | null;
  /** The message this one replies to, shown as a quote in WhatsApp. */
  quoted?: OutboundQuote | null;
  link?: MessageLink;
}

/**
 * A message to quote, already checked to be on the sending number. Meta needs
 * only the id. A linked device draws the quote from the content, so it needs
 * the rest too.
 */
export interface OutboundQuote {
  waMessageId: string;
  /** Written by Kiara, not by the person being answered. */
  fromMe: boolean;
  messageType: string;
  body: string;
  /** A quoted document's file name. */
  filename: string | null;
}

export interface MessageTransport {
  readonly provider: TransportProvider;
  sendText(toE164: string, body: string, options?: SendOptions): Promise<SendResult>;
  sendMedia(
    toE164: string,
    media: OutboundMedia,
    options?: SendOptions,
  ): Promise<SendResult>;
  /**
   * Send a pre-approved template. Outside the 24-hour service window this is
   * the only thing the Business Platform will deliver. OpenWA does not support
   * approved templates; use its free-form text/media methods instead.
   */
  sendTemplate(
    toE164: string,
    contentSid: string,
    variables: TemplateVariables,
    options?: SendOptions,
  ): Promise<SendResult>;
}

/**
 * Media as a transport delivers it to the ingest webhook: one file on an
 * inbound engine event. Small files come inline as `base64`.
 * A file too big for Vercel's 4.5 MB request limit comes as `mediaId`, which
 * Kiara fetches from the same engine with its send token.
 */
export interface InboundMediaBlob {
  base64?: string;
  mediaId?: string;
  size?: number;
  contentType: string;
  filename?: string | null;
}

/**
 * The message a reply answers. `waMessageId` finds the original; the rest is
 * WhatsApp's own copy of it, used only when Kiara never stored the original.
 */
export interface OpenWaQuoted {
  waMessageId: string;
  /** Written by this number; null when the engine could not tell. */
  fromMe: boolean | null;
  messageType: string | null;
  body: string;
  /** Small base64 JPEG preview of a quoted image or video. */
  thumbnail: string | null;
}

/** A live inbound (or fromMe) message pushed by the OpenWA service. */
export interface OpenWaMessageEvent {
  type: "message";
  waMessageId: string;
  fromMe: boolean;
  /**
   * E.164. Null when WhatsApp addressed the chat only by its anonymized `@lid`
   * and the engine could not map it back — which happens on replies sent from
   * the phone app. `chatLid` identifies the chat in that case.
   */
  customerPhone: string | null;
  /**
   * The chat's anonymized `@lid` id, whenever WhatsApp used one. Bound to the
   * conversation the first time it arrives with a resolvable phone, so later
   * lid-only messages still land in the right thread.
   */
  chatLid?: string | null;
  /**
   * A group chat's jid (`…@g.us`). Present only on group messages; when it is
   * set, `customerPhone` is the *participant* who spoke, not the chat.
   */
  chatJid?: string | null;
  /** The group's title, so the thread can be listed by name. */
  groupSubject?: string | null;
  /** Who spoke inside the group — WhatsApp `pushName`. Inbound only. */
  participantName?: string | null;
  timestamp?: number; // unix seconds
  messageType: string; // text | image | audio | voice | video | document | file
  body: string;
  /**
   * The sender's WhatsApp display name (Baileys `pushName`). Inbound only — on a
   * fromMe message this is Kiara's own account name, so the engine sends null.
   * Optional: older engine builds don't send it at all.
   */
  customerName?: string | null;
  media?: InboundMediaBlob[];
  /** On a `reaction`: the WhatsApp id of the message being reacted to. */
  reactionTo?: string | null;
  /** On a swipe-reply: the message it answers. Engines before 2026-12 omit it. */
  quoted?: OpenWaQuoted | null;
  /** On a `location`: where, so the row keeps the coordinates, not just a link. */
  location?: {
    latitude: number;
    longitude: number;
    name?: string | null;
    address?: string | null;
  } | null;
}

/** A delivery/read acknowledgement pushed by the OpenWA service. */
export interface OpenWaAckEvent {
  type: "ack";
  waMessageId: string;
  status: "sent" | "delivered" | "read" | "failed";
}

/** WhatsApp's presence states, as Baileys reports them. */
export type WaPresence =
  | "unavailable"
  | "available"
  | "composing"
  | "recording"
  | "paused";

/**
 * The customer started (or stopped) typing. Never stored — it is true for a
 * couple of seconds and would churn the conversations table for nothing.
 *
 * OpenWA only. The Business Platform exposes no inbound presence at all, so
 * conversations on the Twilio number never show a typing indicator.
 */
export interface OpenWaPresenceEvent {
  type: "presence";
  customerPhone: string | null;
  chatLid?: string | null;
  state: WaPresence;
}

/**
 * Someone edited a message they had already sent. WhatsApp sends the edit as
 * a separate message that points at the original; before the engine knew
 * that, it reached Kiara as a blank «رسالة بدون نص» and the typo stayed.
 * `waMessageId` is the ORIGINAL message's id; `body` is its corrected text.
 */
export interface OpenWaEditEvent {
  type: "edit";
  waMessageId: string;
  body: string;
  fromMe?: boolean;
  timestamp?: number; // unix seconds
}

export type OpenWaEvent =
  | OpenWaMessageEvent
  | OpenWaAckEvent
  | OpenWaPresenceEvent
  | OpenWaEditEvent;
