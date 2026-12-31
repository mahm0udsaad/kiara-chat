import "dotenv/config";
import express from "express";
import QRCode from "qrcode";
import pino from "pino";
import {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import makeWASocket from "@whiskeysockets/baileys";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const config = {
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 2787),
  clientId: process.env.WA_CLIENT_ID || "kiara",
  sendToken: process.env.SEND_TOKEN || "",
  ingestToken: process.env.INGEST_TOKEN || "",
  ingestUrl: process.env.INGEST_URL || "",
  sessionsDir: process.env.SESSIONS_DIR || path.resolve(".sessions"),
  maxMediaBytes: Number(process.env.MAX_MEDIA_BYTES || 20 * 1024 * 1024),
};

if (!config.sendToken) throw new Error("SEND_TOKEN is required");

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const authDir = path.join(config.sessionsDir, `baileys-${config.clientId}`);
let socket = null;
let state = "initializing";
let number = null;
let pushname = null;
let qr = null;
let qrDataUrl = null;
let qrUpdatedAt = null;
let lastReadyAt = null;
let reconnectAttempts = 0;
let restartTimer = null;
let generation = 0;
const qrMaxAgeMs = 55_000;

function digitsFromJid(jid) {
  const normalized = jid ? jidNormalizedUser(jid) : "";
  const match = normalized.match(/^(\d+)(?::\d+)?@s\.whatsapp\.net$/);
  return match?.[1] || null;
}

/**
 * The real message inside WhatsApp's wrappers (disappearing, view-once…).
 * `associatedChildMessage` carries an album photo or the HD copy of a photo;
 * left wrapped, the HD copy reached Kiara as a blank «رسالة بدون نص» right
 * after every HD photo (see describeSpecial for why that copy is skipped).
 */
function unwrapMessage(message) {
  const wrappers = [
    "ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension",
    "documentWithCaptionMessage", "associatedChildMessage",
  ];
  let current = message;
  for (let depth = 0; depth < 5; depth++) {
    const wrapper = wrappers.find((key) => current?.[key]?.message);
    if (!wrapper) break;
    current = current[wrapper].message;
  }
  return current || {};
}

function bodyFromMessage(message) {
  const m = unwrapMessage(message);
  return m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.documentMessage?.caption
    || m.buttonsResponseMessage?.selectedDisplayText
    || m.listResponseMessage?.title
    || m.templateButtonReplyMessage?.selectedDisplayText
    || "";
}

/**
 * A WhatsApp edit: `editedMessage.message.protocolMessage` (or a bare
 * `protocolMessage`) of type MESSAGE_EDIT (14), naming the original by key id
 * and carrying the new content. Returns null for anything else, including an
 * edit with no readable text (nothing useful to put on the original).
 */
const MESSAGE_EDIT = 14;
function editOf(message) {
  const protocol = message?.editedMessage?.message?.protocolMessage || message?.protocolMessage;
  if (!protocol || Number(protocol.type) !== MESSAGE_EDIT) return null;
  const originalId = protocol.key?.id;
  const body = bodyFromMessage(protocol.editedMessage).trim();
  if (!originalId || !body) return null;
  return { originalId, body };
}

/**
 * WhatsApp now sends most edits as `secretEncryptedMessage` (MESSAGE_EDIT),
 * encrypted with the secret the ORIGINAL message carried in
 * `messageContextInfo.messageSecret`. Baileys 7 does not open these, so every
 * such edit reached Kiara as a blank «رسالة بدون نص» a few seconds after the
 * typo it fixed, and no edit was ever applied. The engine keeps each message's
 * secret for as long as it can be edited (WhatsApp allows 15 minutes) and
 * opens the edit itself, the way whatsmeow does (msgsecret.go): HKDF-SHA256 of
 * the secret over id + original sender + editor + "Message Edit", then
 * AES-256-GCM with the message's IV and no additional data.
 */
const SECRET_EDIT_WINDOW_MS = 20 * 60_000;
const MAX_MESSAGE_SECRETS = 20_000;
const messageSecrets = new Map(); // wa message id -> { secret, senders, at }

/** Who sent a message, as non-device jids: its phone and its lid when known. */
function senderJids(key, ownJids) {
  const group = key?.remoteJid?.endsWith("@g.us");
  const raw = key?.fromMe
    ? ownJids
    : group ? [key?.participant, key?.participantAlt] : [key?.remoteJid, key?.remoteJidAlt];
  return [...new Set(raw.filter(Boolean).map((jid) => jidNormalizedUser(jid)).filter(Boolean))];
}

function rememberMessageSecret(msg, ownJids, now = Date.now()) {
  const secret = msg?.message?.messageContextInfo?.messageSecret
    || unwrapMessage(msg?.message).messageContextInfo?.messageSecret;
  const id = msg?.key?.id;
  if (!id || !secret?.length) return;
  messageSecrets.delete(id);
  messageSecrets.set(id, { secret: Buffer.from(secret), senders: senderJids(msg.key, ownJids), at: now });
  for (const [oldId, entry] of messageSecrets) {
    if (messageSecrets.size <= MAX_MESSAGE_SECRETS && now - entry.at <= SECRET_EDIT_WINDOW_MS) break;
    messageSecrets.delete(oldId);
  }
}

/** The plaintext of one secret-encrypted edit, or null when this key does not open it. */
function decryptMessageEdit({ secret, originalId, originalSender, editor, encPayload, encIv }) {
  const info = Buffer.from(`${originalId}${originalSender}${editor}Message Edit`, "utf8");
  const key = Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.alloc(0), info, 32));
  const payload = Buffer.from(encPayload);
  if (payload.length <= 16) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(encIv));
    decipher.setAuthTag(payload.subarray(payload.length - 16));
    return Buffer.concat([decipher.update(payload.subarray(0, payload.length - 16)), decipher.final()]);
  } catch {
    return null;
  }
}

/**
 * A secret-encrypted edit: null when the message is not one, otherwise the
 * original's id and its new text, or `body: null` with a reason when it cannot
 * be opened (secret not seen, e.g. sent before a restart). Either way it is
 * never a bubble of its own.
 */
function secretEditOf(message, key, ownJids, secrets = messageSecrets) {
  const encrypted = message?.secretEncryptedMessage;
  if (!encrypted || Number(encrypted.secretEncType) !== proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT) return null;
  const originalId = encrypted.targetMessageKey?.id;
  if (!originalId) return null;
  const stored = secrets.get(originalId);
  if (!stored) return { originalId, body: null, reason: "secret_not_seen" };
  if (!encrypted.encPayload?.length || !encrypted.encIv?.length) return { originalId, body: null, reason: "empty_payload" };
  // WhatsApp is midway between phone and lid addressing, so the jids hashed in
  // may be either form; a wrong pair just fails the GCM check.
  const editors = senderJids(key, ownJids);
  for (const originalSender of stored.senders) {
    for (const editor of editors) {
      const plain = decryptMessageEdit({
        secret: stored.secret, originalId, originalSender, editor,
        encPayload: encrypted.encPayload, encIv: encrypted.encIv,
      });
      if (!plain) continue;
      const decoded = proto.Message.decode(plain);
      const body = (editOf(decoded)?.body || bodyFromMessage(decoded)).trim();
      return body ? { originalId, body } : { originalId, body: null, reason: "no_text" };
    }
  }
  return { originalId, body: null, reason: "decrypt_failed" };
}

/**
 * Message kinds that carry no text and no media of their own. Without this
 * they reached Kiara as an empty "text" and showed as «رسالة بدون نص».
 * Returns null for ordinary messages, `{ skip: true }` for ones that are not
 * worth a bubble, or the readable body and type to forward instead.
 */
function describeSpecial(message, contentType) {
  const m = unwrapMessage(message);
  // An HD photo or video is sent twice: the normal copy, then the HD copy as
  // a child pointing at it (a motion photo's video likewise). Kiara already
  // has the normal copy, so the second is not a message of its own. Album
  // photos (MEDIA_ALBUM) are children too, and are real photos.
  const HD_IMAGE_DUAL_UPLOAD = 10, HD_VIDEO_DUAL_UPLOAD = 5, MOTION_PHOTO = 12;
  const association = Number(m.messageContextInfo?.messageAssociation?.associationType);
  if ([HD_IMAGE_DUAL_UPLOAD, HD_VIDEO_DUAL_UPLOAD, MOTION_PHOTO].includes(association)) return { skip: true };
  if (contentType === "reactionMessage") {
    const emoji = m.reactionMessage?.text?.trim();
    // Taking a reaction back is not a message.
    if (!emoji) return { skip: true };
    return { messageType: "reaction", body: `تفاعل بـ ${emoji}`, reactionTo: m.reactionMessage?.key?.id || null };
  }
  if (contentType === "locationMessage" || contentType === "liveLocationMessage") {
    const loc = m.locationMessage || m.liveLocationMessage || {};
    const lat = loc.degreesLatitude;
    const lng = loc.degreesLongitude;
    const label = [loc.name, loc.address].filter(Boolean).join(" — ");
    const link = Number.isFinite(lat) && Number.isFinite(lng) ? `https://maps.google.com/?q=${lat},${lng}` : "";
    const head = contentType === "liveLocationMessage" ? "📍 موقع مباشر" : "📍 الموقع";
    return {
      messageType: "location",
      body: [label ? `${head}: ${label}` : head, link].filter(Boolean).join("\n"),
      location: Number.isFinite(lat) && Number.isFinite(lng) ? { latitude: lat, longitude: lng, name: loc.name || null, address: loc.address || null } : null,
    };
  }
  if (contentType === "contactMessage" || contentType === "contactsArrayMessage") {
    const cards = contentType === "contactMessage" ? [m.contactMessage] : (m.contactsArrayMessage?.contacts || []);
    const lines = cards.filter(Boolean).map((card) => {
      const phones = [...String(card.vcard || "").matchAll(/TEL[^:]*:([+\d\s-]+)/g)].map((match) => match[1].trim()).filter(Boolean);
      const name = card.displayName?.trim() || "بدون اسم";
      return phones.length ? `${name} — ${phones.join("، ")}` : name;
    });
    return { messageType: "contacts", body: `👤 جهة اتصال:\n${lines.join("\n")}` };
  }
  if (contentType === "pollCreationMessage" || contentType === "pollCreationMessageV2" || contentType === "pollCreationMessageV3") {
    const poll = m.pollCreationMessage || m.pollCreationMessageV2 || m.pollCreationMessageV3 || {};
    const options = (poll.options || []).map((option) => `• ${option.optionName}`).join("\n");
    return { messageType: "text", body: [`📊 استطلاع: ${poll.name || ""}`.trim(), options].filter(Boolean).join("\n") };
  }
  // Bookkeeping WhatsApp sends alongside real messages: an album header before
  // its photos (which arrive on their own), votes, pins, keep-in-chat flags,
  // and encrypted changes to other messages (message edits are opened in
  // secretEditOf; event/poll edits and encrypted reactions are not content).
  if (["albumMessage", "pollUpdateMessage", "pinInChatMessage", "keepInChatMessage", "senderKeyDistributionMessage", "messageContextInfo",
    "secretEncryptedMessage", "encReactionMessage", "encEventResponseMessage"].includes(contentType)) {
    return { skip: true };
  }
  return null;
}

/**
 * The phone behind a chat. WhatsApp increasingly addresses chats by an
 * anonymized lid; Baileys 7 carries the phone in `remoteJidAlt` /
 * `participantAlt` (the old `senderPn` is kept for older sessions) and keeps a
 * lid→phone table of its own. Without the phone Kiara cannot place a message
 * in a thread it has not seen this lid on before, and drops it.
 */
async function phoneForMessage(sock, key, group, peerJid) {
  const direct = digitsFromJid(key.senderPn)
    || digitsFromJid(group ? key.participantAlt : key.remoteJidAlt)
    || digitsFromJid(peerJid);
  if (direct) return direct;
  if (!peerJid?.endsWith("@lid")) return null;
  try {
    return digitsFromJid(await sock.signalRepository?.lidMapping?.getPNForLID(peerJid));
  } catch (error) {
    logger.warn({ err: error, lid: peerJid }, "lid lookup failed");
    return null;
  }
}

function mediaNode(message) {
  const m = unwrapMessage(message);
  const entries = [
    ["image", m.imageMessage],
    ["video", m.videoMessage],
    ["video", m.ptvMessage], // a round video note
    ["audio", m.audioMessage],
    ["document", m.documentMessage],
    ["sticker", m.stickerMessage],
  ];
  return entries.find(([, value]) => value) || null;
}

/** Wrappers WhatsApp puts around a real message (disappearing, view-once…). */
const QUOTE_WRAPPERS = [
  "ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension",
  "documentWithCaptionMessage", "associatedChildMessage", "groupMentionedMessage", "botInvokeMessage",
];
function unwrapForQuote(message) {
  let current = message;
  for (let depth = 0; depth < 5; depth++) {
    const wrapper = QUOTE_WRAPPERS.find((key) => current?.[key]?.message);
    if (!wrapper) break;
    current = current[wrapper].message;
  }
  return current || {};
}

/** Did this number write the quoted message? null when the ids can't be compared. */
function quotedFromMe(participant, ownJids) {
  const author = participant ? jidNormalizedUser(participant) : "";
  if (!author) return null;
  const own = ownJids.filter(Boolean).map((jid) => jidNormalizedUser(jid)).filter(Boolean);
  if (own.includes(author)) return true;
  // A phone jid never equals a lid, so only a same-kind mismatch proves it
  // was someone else.
  const kind = author.split("@")[1];
  return own.some((jid) => jid.split("@")[1] === kind) ? false : null;
}

const MAX_QUOTE_TEXT = 1000;
const MAX_QUOTE_THUMBNAIL_BYTES = 64 * 1024;

/**
 * The message a swipe-reply answers. WhatsApp hangs it on `contextInfo` of
 * whichever node carries the reply (text, image, voice, document, location…),
 * so every node is checked rather than a list of types. The same field also
 * carries forwards, mentions and disappearing timers, which have no `stanzaId`
 * and are not replies.
 *
 * The id lets Kiara find the original. The copy of its content is only for an
 * original Kiara never stored; an unreadable copy still leaves the id.
 */
function quotedOf(message, ownJids) {
  const context = Object.values(unwrapForQuote(message))
    .find((node) => node?.contextInfo?.stanzaId)?.contextInfo;
  if (!context) return null;
  const quoted = {
    waMessageId: context.stanzaId,
    fromMe: quotedFromMe(context.participant, ownJids),
    messageType: null,
    body: "",
    thumbnail: null,
  };
  try {
    const original = unwrapForQuote(context.quotedMessage);
    const contentType = getContentType(original);
    if (!contentType) return quoted;
    const special = describeSpecial(original, contentType);
    const [kind, node] = mediaNode(original) || [];
    const body = special?.body || bodyFromMessage(original) || (kind === "document" && node.fileName) || "";
    quoted.messageType = special?.messageType || (kind === "audio" && node.ptt ? "voice" : kind) || (body ? "text" : null);
    quoted.body = body.slice(0, MAX_QUOTE_TEXT);
    if ((kind === "image" || kind === "video") && node.jpegThumbnail?.length) {
      const bytes = Buffer.from(node.jpegThumbnail, typeof node.jpegThumbnail === "string" ? "base64" : undefined);
      if (bytes.length && bytes.length <= MAX_QUOTE_THUMBNAIL_BYTES) quoted.thumbnail = bytes.toString("base64");
    }
  } catch (error) {
    logger.warn({ err: error, id: context.stanzaId }, "quoted content unreadable");
  }
  return quoted;
}

/**
 * WhatsApp draws an outgoing quote from content we supply, not only from the
 * id, so each kind of original gets the smallest message of its own kind.
 */
const QUOTED_CONTENT = {
  image: ({ text }) => ({ imageMessage: { mimetype: "image/jpeg", caption: text } }),
  video: ({ text }) => ({ videoMessage: { mimetype: "video/mp4", caption: text } }),
  voice: () => ({ audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } }),
  audio: () => ({ audioMessage: { mimetype: "audio/mpeg", ptt: false } }),
  document: ({ text, filename }) => ({ documentMessage: { fileName: filename || "file", caption: text } }),
  file: ({ text, filename }) => ({ documentMessage: { fileName: filename || "file", caption: text } }),
  sticker: () => ({ stickerMessage: { mimetype: "image/webp" } }),
  location: () => ({ locationMessage: {} }),
  contacts: () => ({ contactMessage: {} }),
};

/**
 * The `quoted` message Baileys wants for a reply going to `jid`, or null to
 * send it without a quote. Everything is checked here, before the send:
 * Baileys throws on a quote with no content, and a send that failed must not
 * be retried, because it may already have reached the customer.
 */
function quotedForSend(quoted, jid) {
  const id = typeof quoted?.waMessageId === "string" ? quoted.waMessageId.trim() : "";
  if (!id || typeof quoted.fromMe !== "boolean") return null;
  const text = typeof quoted.body === "string" ? quoted.body.slice(0, MAX_QUOTE_TEXT) : "";
  const filename = typeof quoted.filename === "string" ? quoted.filename : "";
  const build = Object.hasOwn(QUOTED_CONTENT, quoted.messageType) ? QUOTED_CONTENT[quoted.messageType] : null;
  if (!build && !text) return null;
  return {
    key: { remoteJid: jid, fromMe: quoted.fromMe, id },
    message: build ? build({ text, filename }) : { conversation: text },
  };
}

/**
 * Kiara runs on Vercel, which refuses any request over 4.5 MB before Kiara
 * sees it (413 FUNCTION_PAYLOAD_TOO_LARGE). A file sent inline as base64 grows
 * by a third, so every PDF, video or photo over ~3.3 MB was refused and the
 * whole message was lost: about 20 a number between 2026-11-26 and 12-15.
 * Bigger files are held here instead, and the event carries only an id that
 * Kiara fetches from GET /media/:id with the send token.
 */
const INLINE_MEDIA_MAX_BYTES = Number(process.env.INLINE_MEDIA_MAX_BYTES || 2.5 * 1024 * 1024);
/** Kiara fetches during the ingest request; this is only the backstop. */
const MEDIA_HOLD_MS = 10 * 60_000;
const heldMedia = new Map();

function holdMedia(buffer, contentType, now = Date.now()) {
  for (const [id, entry] of heldMedia) {
    if (now - entry.at > MEDIA_HOLD_MS) heldMedia.delete(id);
  }
  const id = crypto.randomBytes(18).toString("base64url");
  heldMedia.set(id, { buffer, contentType, at: now });
  return id;
}

/** The event's file as Kiara receives it: inline when small, by id otherwise. */
function mediaForIngest(buffer, contentType, filename) {
  if (buffer.length <= INLINE_MEDIA_MAX_BYTES) {
    return { base64: buffer.toString("base64"), contentType, filename };
  }
  return { mediaId: holdMedia(buffer, contentType), size: buffer.length, contentType, filename };
}

async function postIngest(event) {
  if (!config.ingestUrl || !config.ingestToken) return;
  // Kiara downloads a held file before it answers, so allow for that.
  const held = (event.media || []).filter((item) => item.mediaId);
  try {
    const response = await fetch(config.ingestUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.ingestToken}`,
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(held.length ? 60_000 : 20_000),
    });
    if (!response.ok) {
      logger.warn({
        status: response.status,
        body: (await response.text()).slice(0, 300),
        type: event.type,
        id: event.waMessageId,
        messageType: event.messageType,
      }, "ingest rejected event");
    }
  } catch (error) {
    logger.warn({ err: error, type: event.type, id: event.waMessageId }, "failed to deliver ingest event");
  } finally {
    for (const item of held) heldMedia.delete(item.mediaId);
  }
}

function scheduleRestart(delay = Math.min(60_000, 3_000 * 2 ** Math.min(reconnectAttempts, 5))) {
  if (restartTimer) return;
  reconnectAttempts += 1;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    void startSocket();
  }, delay);
}

async function archiveInvalidAuth() {
  try {
    await fs.access(authDir);
    await fs.rename(authDir, `${authDir}.invalid-${Date.now()}`);
  } catch (error) {
    if (error?.code !== "ENOENT") logger.warn({ err: error }, "could not archive invalid auth");
  }
}

/**
 * WhatsApp refuses (405) any client reporting a WhatsApp Web version it has
 * retired: no connection, and so no QR either. Each version lasts about two
 * months. On 2026-12-01 the one Baileys recommends was retired and took both
 * numbers down, so a public list is checked as well, and a refused version is
 * skipped on the next try. If the list can't be reached, the last version
 * known to work is still there. WA_VERSION ("2.3000.N") is tried first.
 */
const KNOWN_GOOD_VERSION = [2, 3000, 1056670190]; // accepted 2026-12-01
const VERSION_LIST_URL = "https://raw.githubusercontent.com/wppconnect-team/wa-version/main/versions.json";
const refusedVersions = new Set();

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[a-z]+)?$/.exec(typeof value === "string" ? value.trim() : "");
  return match ? match.slice(1, 4).map(Number) : null;
}

/** Newest first, without repeats, with WA_VERSION ahead of everything. */
function versionCandidates(override, found) {
  const newest = found.filter(Boolean).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
  const seen = new Set();
  return [override, ...newest].filter((version) => {
    if (!version || seen.has(version.join("."))) return false;
    return seen.add(version.join("."));
  });
}

/** The first version not refused yet; once all have been, start over. */
function pickVersion(candidates, refused) {
  const usable = candidates.find((version) => !refused.has(version.join(".")));
  if (usable) return usable;
  refused.clear();
  return candidates[0];
}

async function publishedVersion() {
  try {
    const response = await fetch(VERSION_LIST_URL, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseVersion((await response.json()).currentVersion);
  } catch (error) {
    logger.warn({ err: error }, "WhatsApp version list unavailable");
    return null;
  }
}

async function chooseVersion() {
  const [published, baileys] = await Promise.all([publishedVersion(), fetchLatestBaileysVersion()]);
  const candidates = versionCandidates(
    parseVersion(process.env.WA_VERSION),
    [published, baileys.version, KNOWN_GOOD_VERSION],
  );
  return pickVersion(candidates, refusedVersions);
}

/**
 * WhatsApp hands over what waited while we were offline in batches of 100, and
 * holds everything behind a batch, live messages included, until it is dealt with.
 *
 * It sends contacts' status posts as a `<status>` stanza, which Baileys rc14
 * does not know and never confirms. They came back on every reconnect until they
 * filled the batch: on 2026-12-30 the third number said "ready" and received
 * nothing for hours. rc14 also asks for one batch only, so a backlog over 100
 * stayed put. Baileys 7.3 does both of these itself.
 */
const NEXT_BATCH_DELAY_MS = 1_000;
function keepIncomingMoving(sock) {
  let catchingUp = false;
  let timer = null;
  const stop = () => { catchingUp = false; clearTimeout(timer); };

  // Kiara does not show status posts, so confirming them is all they need.
  sock.ws.on("CB:status", (node) => {
    sock.sendMessageAck(node).catch((error) => logger.warn({ err: error, id: node.attrs?.id }, "status post not confirmed"));
  });

  sock.ws.on("CB:ib,,offline_preview", () => { catchingUp = true; });
  sock.ws.on("CB:ib,,offline", stop);
  sock.ws.on("close", stop);
  sock.ws.on("frame", (node) => {
    if (!catchingUp || node?.attrs?.offline === undefined || node.tag === "ib") return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!catchingUp || !sock.ws.isOpen) return;
      sock.sendNode({ tag: "ib", attrs: {}, content: [{ tag: "offline_batch", attrs: { count: "100" } }] })
        .catch((error) => logger.warn({ err: error }, "next offline batch not requested"));
    }, NEXT_BATCH_DELAY_MS);
  });
}

async function startSocket() {
  const currentGeneration = ++generation;
  try {
    socket?.end?.(new Error("restarting"));
  } catch {}
  socket = null;
  state = "initializing";
  qr = null;
  qrDataUrl = null;
  qrUpdatedAt = null;

  await fs.mkdir(authDir, { recursive: true });
  const { state: authState, saveCreds } = await useMultiFileAuthState(authDir);
  const version = await chooseVersion();
  logger.info({ version: version.join(".") }, "connecting as WhatsApp Web version");
  const sock = makeWASocket({
    version,
    auth: {
      creds: authState.creds,
      keys: makeCacheableSignalKeyStore(authState.keys, logger),
    },
    logger,
    browser: ["Kiara Chat", "Chrome", "1.0.0"],
    markOnlineOnConnect: false,
    syncFullHistory: true,
    generateHighQualityLinkPreview: false,
  });
  socket = sock;
  keepIncomingMoving(sock);

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async (update) => {
    if (currentGeneration !== generation) return;
    if (update.qr) {
      state = "awaiting_qr";
      qr = update.qr;
      qrDataUrl = await QRCode.toDataURL(update.qr, { margin: 1, width: 360 });
      qrUpdatedAt = Date.now();
      number = null;
      pushname = null;
    }
    if (update.connection === "open") {
      state = "ready";
      reconnectAttempts = 0;
      qr = null;
      qrDataUrl = null;
      qrUpdatedAt = null;
      number = digitsFromJid(sock.user?.id);
      pushname = sock.user?.name || null;
      lastReadyAt = Date.now();
      logger.info({ number }, "WhatsApp ready");
    }
    if (update.connection === "close") {
      const code = update.lastDisconnect?.error?.output?.statusCode
        || update.lastDisconnect?.error?.statusCode
        || update.lastDisconnect?.error?.data?.statusCode;
      logger.warn({ code }, "WhatsApp connection closed");
      if (code === 405) refusedVersions.add(version.join("."));
      socket = null;
      state = "disconnected";
      if (code === DisconnectReason.loggedOut || code === 401 || code === 403) {
        number = null;
        pushname = null;
        await archiveInvalidAuth();
        scheduleRestart(2_000);
      } else {
        scheduleRestart();
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages }) => {
    for (const msg of messages || []) {
      const remoteJid = msg.key?.remoteJid;
      const message = unwrapMessage(msg.message);
      const ownJids = [sock.user?.id, sock.user?.lid];
      // Any later edit of this message is encrypted with its secret.
      rememberMessageSecret(msg, ownJids);
      // An edit is its own message pointing at the original. Unhandled, it
      // reached Kiara as a blank «رسالة بدون نص» and the typo stayed; send
      // the corrected text for the original instead.
      const secretEdit = secretEditOf(message, msg.key || {}, ownJids);
      if (secretEdit && !secretEdit.body) {
        logger.warn({ id: msg.key?.id, originalId: secretEdit.originalId, reason: secretEdit.reason }, "encrypted edit not opened; original left as it was");
        continue;
      }
      if (secretEdit) logger.info({ id: msg.key?.id, originalId: secretEdit.originalId }, "encrypted edit opened");
      const edit = secretEdit || editOf(message);
      if (edit) {
        if (remoteJid && remoteJid !== "status@broadcast") {
          await postIngest({
            type: "edit",
            waMessageId: edit.originalId,
            body: edit.body,
            fromMe: Boolean(msg.key?.fromMe),
            timestamp: Number(msg.messageTimestamp || Math.floor(Date.now() / 1000)),
          });
        }
        continue;
      }
      const contentType = getContentType(message);
      if (!remoteJid || !msg.key?.id || !contentType || contentType === "protocolMessage" || contentType === "editedMessage" || remoteJid === "status@broadcast") continue;

      const group = remoteJid.endsWith("@g.us");
      const fromMe = Boolean(msg.key.fromMe);
      const participantJid = msg.key.participant || msg.key.senderPn || null;
      const peerJid = group ? participantJid : remoteJid;
      const special = describeSpecial(msg.message, contentType);
      if (special?.skip) continue;
      const customerPhone = await phoneForMessage(sock, msg.key, group, peerJid);
      const chatLid = remoteJid.endsWith("@lid") ? remoteJid : null;
      let groupSubject = null;
      if (group) {
        try { groupSubject = (await sock.groupMetadata(remoteJid)).subject || null; } catch {}
      }

      const media = [];
      const mediaEntry = mediaNode(message);
      if (mediaEntry) {
        try {
          const [, node] = mediaEntry;
          const buffer = await downloadMediaMessage(msg, "buffer", {}, { logger, reuploadRequest: sock.updateMediaMessage });
          if (buffer.length <= config.maxMediaBytes) {
            media.push(mediaForIngest(buffer, node.mimetype || "application/octet-stream", node.fileName || null));
          } else {
            logger.warn({ id: msg.key.id, size: buffer.length }, "media over the size limit; sent without the file");
          }
        } catch (error) {
          logger.warn({ err: error, id: msg.key.id }, "media download failed");
        }
      }

      const body = special?.body ?? bodyFromMessage(message);
      let messageType = special?.messageType || mediaEntry?.[0] || "text";
      // A kind this engine does not read yet. Sent as "unsupported" so staff
      // see «رسالة غير مدعومة» rather than a blank, and logged so it can be added.
      if (!special && !mediaEntry && !body.trim()) {
        logger.warn({ id: msg.key.id, contentType, keys: Object.keys(message) }, "message with no text or media; sent as unsupported");
        messageType = "unsupported";
      }

      await postIngest({
        type: "message",
        waMessageId: msg.key.id,
        fromMe,
        customerPhone,
        customerName: fromMe ? null : (msg.pushName || null),
        chatLid,
        chatJid: remoteJid,
        groupSubject,
        participantName: fromMe ? null : (msg.pushName || null),
        messageType,
        body,
        reactionTo: special?.reactionTo || null,
        quoted: quotedOf(msg.message, [sock.user?.id, sock.user?.lid]),
        location: special?.location || null,
        timestamp: Number(msg.messageTimestamp || Math.floor(Date.now() / 1000)),
        media,
      });
    }
  });

  sock.ev.on("messages.update", async (updates) => {
    const statuses = { 2: "sent", 3: "delivered", 4: "read" };
    for (const item of updates || []) {
      const status = statuses[item.update?.status];
      if (item.key?.id && status) await postIngest({ type: "ack", waMessageId: item.key.id, status });
    }
  });

  // The phone's answer to POST /history/fetch. Saved to disk only, never sent
  // to Kiara: it is read to recover messages the engine once stored blank.
  sock.ev.on("messaging-history.set", async ({ messages, syncType, peerDataRequestSessionId, chunkOrder }) => {
    if (syncType !== proto.HistorySync.HistorySyncType.ON_DEMAND) return;
    try {
      await saveHistoryDump({ requestId: peerDataRequestSessionId || null, chunkOrder: chunkOrder ?? null, messages });
    } catch (error) {
      logger.warn({ err: error }, "history dump failed");
    }
  });


  sock.ev.on("presence.update", async ({ id, presences }) => {
    for (const [jid, presence] of Object.entries(presences || {})) {
      const value = presence?.lastKnownPresence;
      if (!value) continue;
      await postIngest({
        type: "presence",
        customerPhone: digitsFromJid(jid) || digitsFromJid(id),
        chatLid: id?.endsWith("@lid") ? id : null,
        state: value,
      });
    }
  });
}

async function forceNewQr() {
  if (state === "ready") throw Object.assign(new Error("already linked"), { status: 409 });
  generation += 1;
  try { socket?.end?.(new Error("fresh QR requested")); } catch {}
  socket = null;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  try {
    await fs.access(authDir);
    await fs.rename(authDir, `${authDir}.refresh-${Date.now()}`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  await startSocket();
}

function requireAuth(req, res, next) {
  if (req.get("authorization") !== `Bearer ${config.sendToken}`) return res.status(401).json({ error: "Unauthorized" });
  next();
}

function waJid(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) throw Object.assign(new Error("invalid recipient"), { status: 400 });
  return `${digits}@s.whatsapp.net`;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-y", ...args],
      { timeout: 30_000, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

/**
 * WhatsApp only plays a voice note that is Opus in an Ogg container. The app
 * records AAC in MP4 and Chrome records WebM, so those are re-encoded.
 *
 * `native` copies what the WhatsApp app itself writes (16 kHz voip Opus,
 * 120 ms frames, no tags) and sends a waveform and duration with it, as the
 * phone does. Plain 48 kHz Opus with no waveform (`legacy`, used 2026-10-12 to
 * 2026-10-24) was accepted by WhatsApp but specialists could not play it.
 */
const VOICE_ENCODINGS = {
  native: [
    "-map_metadata", "-1", "-vn", "-ac", "1", "-ar", "16000",
    "-c:a", "libopus", "-application", "voip", "-b:a", "24k", "-frame_duration", "120",
    "-avoid_negative_ts", "make_zero",
  ],
  legacy: [
    "-vn", "-c:a", "libopus", "-b:a", "32k", "-ac", "1", "-ar", "48000",
    "-avoid_negative_ts", "make_zero",
  ],
};

/** Test-only switch (`media.voiceVariant`); the app never sends one, so it gets `native`. */
const VOICE_VARIANTS = {
  native: { encoding: "native", waveform: true },
  legacy: { encoding: "legacy", waveform: false },
  "legacy-waveform": { encoding: "legacy", waveform: true },
};

/** Duration and the 64-bar waveform WhatsApp draws on a voice bubble (0–100 each). */
async function voiceShape(file) {
  // 8 kHz mono PCM is plenty for 64 bars and a whole-second duration.
  const pcm = await runFfmpeg(["-i", file, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]);
  const samples = Math.floor(pcm.length / 2);
  if (!samples) throw new Error("no audio samples");
  const bars = 64;
  const block = Math.max(1, Math.floor(samples / bars));
  const levels = [];
  for (let i = 0; i < bars; i++) {
    let sum = 0;
    let count = 0;
    for (let j = i * block; j < Math.min(samples, (i + 1) * block); j++) {
      sum += Math.abs(pcm.readInt16LE(j * 2));
      count++;
    }
    levels.push(count ? sum / count : 0);
  }
  const peak = Math.max(...levels) || 1;
  return {
    seconds: Math.max(1, Math.round(samples / 8000)),
    waveform: new Uint8Array(levels.map((level) => Math.round((level / peak) * 100))),
  };
}

async function toVoiceNote(bytes, { encoding, waveform, reencode }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kiara-voice-"));
  const input = path.join(dir, "in");
  const output = path.join(dir, "out.ogg");
  try {
    await fs.writeFile(input, bytes);
    let audio = bytes;
    let file = input;
    if (reencode) {
      await runFfmpeg(["-i", input, ...VOICE_ENCODINGS[encoding], "-f", "ogg", output]);
      audio = await fs.readFile(output);
      file = output;
      if (!audio.length) throw new Error("ffmpeg produced an empty file");
    }
    // A missing waveform still leaves a playable note; Baileys then works out the duration.
    const shape = waveform
      ? await voiceShape(file).catch((error) => {
          logger.warn({ err: error }, "voice note waveform failed");
          return null;
        })
      : null;
    return { audio, seconds: shape?.seconds, waveform: shape?.waveform };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function mediaContent(media) {
  const bytes = Buffer.from(media.base64 || "", "base64");
  if (!bytes.length || bytes.length > config.maxMediaBytes) throw Object.assign(new Error("invalid media"), { status: 400 });
  const type = String(media.contentType || "application/octet-stream");
  const caption = media.caption || "";
  if (type.startsWith("image/")) return { image: bytes, mimetype: type, caption };
  if (type.startsWith("video/")) return { video: bytes, mimetype: type, caption };
  if (type.startsWith("audio/")) {
    if (!media.ptt) return { audio: bytes, mimetype: type, ptt: false };
    const isOgg = /^audio\/(ogg|opus)/i.test(type);
    const variantName = VOICE_VARIANTS[media.voiceVariant] ? media.voiceVariant : "native";
    try {
      const note = await toVoiceNote(bytes, { ...VOICE_VARIANTS[variantName], reencode: !isOgg });
      logger.info(
        { variant: variantName, from: type, bytes: note.audio.length, seconds: note.seconds ?? null, waveform: Boolean(note.waveform) },
        "voice note prepared",
      );
      return {
        audio: note.audio,
        mimetype: isOgg ? type : "audio/ogg; codecs=opus",
        ptt: true,
        ...(note.seconds ? { seconds: note.seconds } : {}),
        ...(note.waveform ? { waveform: note.waveform } : {}),
      };
    } catch (error) {
      if (isOgg) return { audio: bytes, mimetype: type, ptt: true };
      // A plain audio file she can play beats a voice bubble that never opens.
      logger.warn({ err: error, type }, "voice note conversion failed; sending as an audio file");
      return { audio: bytes, mimetype: type, ptt: false };
    }
  }
  return { document: bytes, mimetype: type, fileName: media.filename || "file", caption };
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "28mb" }));
app.get("/health", (_req, res) => res.json({ ok: true, state }));
app.use(requireAuth);
app.get("/status", (_req, res) => res.json({ state, number, pushname, qrUpdatedAt, qrMaxAgeMs, lastReadyAt, reconnectAttempts }));
app.get("/qr", (_req, res) => res.json({ state, qr, qrDataUrl, qrUpdatedAt, qrMaxAgeMs }));
/** A file held back from an ingest event because it was too big to send inline. */
app.get("/media/:id", (req, res) => {
  const entry = heldMedia.get(req.params.id);
  if (!entry) return res.status(404).json({ error: "media not held" });
  res.set("content-type", entry.contentType || "application/octet-stream");
  res.send(entry.buffer);
});
app.post("/qr/refresh", async (_req, res) => {
  try { await forceNewQr(); res.json({ ok: true }); }
  catch (error) { res.status(error.status || 500).json({ error: error.message || "refresh failed" }); }
});
app.post("/messages", async (req, res) => {
  try {
    if (state !== "ready" || !socket) throw Object.assign(new Error("WhatsApp is not connected"), { status: 503 });
    const content = req.body?.media ? await mediaContent(req.body.media) : { text: String(req.body?.body || "") };
    if (!req.body?.media && !content.text.trim()) throw Object.assign(new Error("message body is required"), { status: 400 });
    const jid = waJid(req.body?.to);
    const quoted = quotedForSend(req.body?.quoted, jid);
    const sent = await socket.sendMessage(jid, content, quoted ? { quoted } : {});
    res.json({ waMessageId: sent.key.id });
  } catch (error) {
    logger.warn({ err: error }, "message send failed");
    res.status(error.status || 500).json({ error: error.message || "send failed" });
  }
});
app.post("/presence/watch", async (req, res) => {
  if (state !== "ready" || !socket) return res.status(503).json({ error: "WhatsApp is not connected" });
  const phones = Array.isArray(req.body?.phones) ? req.body.phones : [];
  await Promise.allSettled(phones.slice(0, 250).map((phone) => socket.presenceSubscribe(waJid(phone))));
  res.json({ ok: true, watched: phones.length });
});
/**
 * Learn the lid of each phone Kiara cares about (its drivers and specialists)
 * before their first lid-addressed message arrives, so that message carries a
 * phone and lands in the right thread. Baileys answers from its own table and
 * only asks WhatsApp about phones it has not mapped yet.
 */
app.post("/lids/seed", async (req, res) => {
  if (state !== "ready" || !socket) return res.status(503).json({ error: "WhatsApp is not connected" });
  const phones = (Array.isArray(req.body?.phones) ? req.body.phones : []).slice(0, 250);
  try {
    const jids = phones.map((phone) => waJid(phone));
    const mappings = jids.length ? await socket.signalRepository?.lidMapping?.getLIDsForPNs(jids) : [];
    res.json({ ok: true, asked: jids.length, mapped: mappings?.length || 0 });
  } catch (error) {
    logger.warn({ err: error }, "lid seed failed");
    res.status(error.status || 500).json({ error: error.message || "lid seed failed" });
  }
});

/**
 * On-demand history: asks the linked phone for up to 50 messages of one chat
 * older than a given message, the way WhatsApp Web scrolls back. The answer
 * arrives later as a history sync and is written to `history-dumps/` (see
 * saveHistoryDump). Used to recover rows stored blank before 2026-12-06.
 */
const historyDir = path.resolve(process.env.HISTORY_DIR || "history-dumps");

async function saveHistoryDump({ requestId, chunkOrder, messages }) {
  await fs.mkdir(historyDir, { recursive: true });
  const toPlain = (info) => proto.WebMessageInfo.toObject(info, { longs: String, bytes: String, enums: String });
  const entries = (messages || []).map((info) => {
    const inner = unwrapMessage(info.message);
    return {
      id: info.key?.id || null,
      fromMe: Boolean(info.key?.fromMe),
      remoteJid: info.key?.remoteJid || null,
      timestamp: Number(info.messageTimestamp || 0),
      contentType: getContentType(inner) || null,
      body: bodyFromMessage(info.message),
      stubType: info.messageStubType ?? null,
      raw: toPlain(info),
    };
  });
  const file = path.join(historyDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${requestId || "unknown"}-${chunkOrder ?? 0}.json`);
  await fs.writeFile(file, JSON.stringify({ requestId, chunkOrder, count: entries.length, entries }, null, 2));
  logger.info({ file, count: entries.length, requestId }, "history dump saved");
}

app.get("/history/chat-jids", async (req, res) => {
  if (state !== "ready" || !socket) return res.status(503).json({ error: "WhatsApp is not connected" });
  try {
    const pn = waJid(req.query.phone);
    const lid = await socket.signalRepository?.lidMapping?.getLIDForPN(pn).catch(() => null);
    res.json({ pn, lid: lid || null });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || "lookup failed" });
  }
});

app.post("/history/fetch", async (req, res) => {
  if (state !== "ready" || !socket) return res.status(503).json({ error: "WhatsApp is not connected" });
  const { chatJid, oldestMsgId, oldestMsgFromMe, oldestMsgTimestamp, count } = req.body || {};
  const seconds = Number(oldestMsgTimestamp);
  if (typeof chatJid !== "string" || !/@(s\.whatsapp\.net|lid)$/.test(chatJid)
    || typeof oldestMsgId !== "string" || !oldestMsgId.trim() || !Number.isFinite(seconds) || seconds <= 0) {
    return res.status(400).json({ error: "chatJid, oldestMsgId and oldestMsgTimestamp (unix seconds) are required" });
  }
  try {
    const requestId = await socket.fetchMessageHistory(
      Math.min(Math.max(Number(count) || 50, 1), 50),
      { remoteJid: chatJid, id: oldestMsgId.trim(), fromMe: Boolean(oldestMsgFromMe) },
      Math.round(seconds * 1000),
    );
    logger.info({ chatJid, oldestMsgId, requestId }, "history requested");
    res.json({ ok: true, requestId });
  } catch (error) {
    logger.warn({ err: error, chatJid }, "history request failed");
    res.status(error.status || 500).json({ error: error.message || "history request failed" });
  }
});

app.listen(config.port, config.host, () => logger.info({ host: config.host, port: config.port }, "Kiara WhatsApp gateway listening"));
void startSocket();

