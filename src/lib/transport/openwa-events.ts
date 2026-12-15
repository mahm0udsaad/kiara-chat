import type { OpenWaEvent, OpenWaQuoted } from "./types";

const PRESENCE = new Set(["unavailable", "available", "composing", "recording", "paused"]);
const ACKS = new Set(["sent", "delivered", "read", "failed"]);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value == null || typeof value === "string";
}

/** Validate the authenticated engine payload before touching conversation data. */
export function isOpenWaEvent(value: unknown): value is OpenWaEvent {
  if (!record(value)) return false;
  if (value.type === "ack") {
    return typeof value.waMessageId === "string" && !!value.waMessageId.trim()
      && typeof value.status === "string" && ACKS.has(value.status);
  }
  if (value.type === "edit") {
    return typeof value.waMessageId === "string" && !!value.waMessageId.trim()
      && typeof value.body === "string" && !!value.body.trim()
      && (value.fromMe == null || typeof value.fromMe === "boolean");
  }
  if (value.type === "presence") {
    return optionalString(value.customerPhone) && optionalString(value.chatLid)
      && typeof value.state === "string" && PRESENCE.has(value.state);
  }
  if (value.type !== "message" || typeof value.waMessageId !== "string"
    || !value.waMessageId.trim() || typeof value.fromMe !== "boolean") return false;
  for (const key of ["customerPhone", "chatLid", "chatJid", "groupSubject",
    "participantName", "customerName", "messageType", "body"]) {
    if (!optionalString(value[key])) return false;
  }
  if (value.timestamp !== undefined && (typeof value.timestamp !== "number"
    || !Number.isFinite(value.timestamp) || value.timestamp <= 0
    || !Number.isFinite(new Date(value.timestamp * 1000).getTime()))) return false;
  if (value.media != null && (!Array.isArray(value.media) || !value.media.every((blob) =>
    record(blob)
    && (typeof blob.base64 === "string"
      || (typeof blob.mediaId === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(blob.mediaId)))
    && typeof blob.contentType === "string" && !!blob.contentType.trim()
    && optionalString(blob.filename)))) return false;
  return true;
}

/** Above the engine's own 64 KB limit, once base64-encoded. */
const MAX_THUMBNAIL_CHARS = 100_000;

/**
 * The quote on a message event, or null. Read apart from `isOpenWaEvent` so a
 * malformed quote costs only the quote, never the customer's reply.
 */
export function quotedFrom(event: { quoted?: unknown }): OpenWaQuoted | null {
  const quoted = event.quoted;
  if (!record(quoted) || typeof quoted.waMessageId !== "string") return null;
  const waMessageId = quoted.waMessageId.trim();
  if (!waMessageId) return null;
  const { fromMe, messageType, body, thumbnail } = quoted;
  return {
    waMessageId,
    fromMe: typeof fromMe === "boolean" ? fromMe : null,
    messageType: typeof messageType === "string" && messageType ? messageType : null,
    body: typeof body === "string" ? body : "",
    thumbnail: typeof thumbnail === "string" && thumbnail && thumbnail.length <= MAX_THUMBNAIL_CHARS
      ? thumbnail
      : null,
  };
}
