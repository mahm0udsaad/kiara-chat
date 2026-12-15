import { isOpenWaEvent, quotedFrom } from "@/lib/transport/openwa-events";
import { inboxProvider } from "@/lib/transport/inbox-provider";
import { staffKindForConversation, staffKindForPhone } from "@/lib/staff-threads";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { senderForIngestToken } from "@/lib/whatsapp-senders";
/**
 * POST /api/webhooks/openwa
 * Ingest endpoint for the persistent OpenWA service. Server-to-server, bearer
 * authenticated (OPENWA_INGEST_TOKEN). Persists live inbound + fromMe messages
 * into Kiara's conversations/messages, deduped by the WhatsApp message id, and
 * flags "handled on WhatsApp" for phone-app replies our app didn't send.
 */
import { after, NextRequest, NextResponse } from "next/server";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { runBotTurn } from "@/lib/bot/reply";
import { broadcastTyping } from "@/lib/presence";
import { notifyInboundInboxMessage } from "@/lib/inbox-notifications";
import {
  findOrCreateConversation,
  findOrCreateGroupConversation,
  findConversationByLid,
  findConversationByPhone,
  rememberChatLid,
  hasMessageWithSid,
  saveMessage,
  bumpConversationActivity,
  markHandledOnWhatsApp,
  rememberConversationTransport,
  updateDeliveryStatus,
} from "@/lib/server-conversations";
import {
  uploadBase64Media,
  messageTypeFromContentType,
  storeMediaFromUrl,
  type StoredMediaSlot,
} from "@/lib/storage-media";
import { ORDERS_ENGINE } from "@/lib/transport/openwa";
import { engineConfigFor } from "@/lib/whatsapp-senders";
import { clipQuote, resolveReplyTo } from "@/lib/reply-context";
import type { ReplyTo } from "@/lib/reply-quote";
import type { OpenWaEvent, OpenWaQuoted } from "@/lib/transport/types";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Which engine sent this, told apart by its ingest token: the orders number
 * (`openwa`, OPENWA_INGEST_TOKEN) or a customer-facing number listed in
 * `whatsapp_senders` (e.g. `openwa_cs`, OPENWA_CS_INGEST_TOKEN). The token is
 * the only proof; nothing in the body can claim an account.
 */
function engineAccount(request: NextRequest): string | null {
  const header = request.headers.get("authorization");
  const ordersToken = process.env.OPENWA_INGEST_TOKEN;
  if (ordersToken && header === `Bearer ${ordersToken}`) return "openwa";
  return senderForIngestToken(header);
}

/** Older than this and the message is history replay, not a live question. */
const LIVE_WINDOW_MS = 10 * 60_000;

function isLive(timestampSeconds: number | undefined): boolean {
  if (!timestampSeconds) return true; // no timestamp => live push
  const age = Date.now() - timestampSeconds * 1000;
  return age >= -60_000 && age <= LIVE_WINDOW_MS;
}

function normalizeE164(value: string): string | null {
  const s = (value || "").trim();
  if (!s) return null;
  if (s.startsWith("+")) return s;
  const digits = s.replace(/\D/g, "");
  return digits ? `+${digits}` : null;
}

/**
 * Is this event from (or to) a driver or specialist? While customers are on
 * the Business number, those are the only chats the orders number carries —
 * see `src/lib/staff-threads.ts`.
 */
async function isFieldTeamEvent(event: OpenWaEvent): Promise<boolean> {
  if (event.type !== "message" && event.type !== "presence") return false;
  if (event.type === "message" && event.chatJid?.trim().endsWith("@g.us")) return false;
  const phone = normalizeE164(event.customerPhone ?? "");
  if (phone) return Boolean(await staffKindForPhone(phone));
  const lid = event.chatLid?.trim();
  if (!lid) return false;
  const conv = await findConversationByLid(lid);
  return Boolean(conv && (await staffKindForConversation(conv.id)));
}

/**
 * Bind a chat's lid to its thread whenever an event names both.
 *
 * WhatsApp addresses many chats only by an anonymized lid, and a lid-only
 * message can be placed only in a thread that already knows that lid. The
 * binding used to happen deep in message handling — after the dedupe, so the
 * echo of the app's own send, which is often the one event carrying both the
 * phone and the lid, returned before it could teach anything. Learning first,
 * from any event and before any early return, means the next lid-only reply
 * from that person lands in their thread instead of being dropped.
 */
async function learnChatLid(event: OpenWaEvent): Promise<void> {
  if (event.type !== "message") return;
  const lid = event.chatLid?.trim();
  const phone = normalizeE164(event.customerPhone ?? "");
  if (!lid || !phone || event.chatJid?.trim().endsWith("@g.us")) return;
  const conv = await findConversationByPhone(phone);
  if (conv) await rememberChatLid(conv.id, lid);
}

/** Message kinds that are notices rather than something to reply to. */
const NOTICE_TYPES = new Set(["reaction", "location", "contacts"]);

/**
 * A reaction says which message it is about, the way the Meta webhook shows
 * it: "تفاعل بـ 👍 على: «…»". The target is usually an order notification or
 * a reply the office sent, both stored with their WhatsApp id.
 */
async function quoteReaction(
  conversationId: string,
  body: string,
  targetId: string,
): Promise<string> {
  const { data } = await getAdminSupabaseClient()
    .from("messages")
    .select("content")
    .eq("conversation_id", conversationId)
    .eq("external_message_sid", targetId)
    .maybeSingle();
  const text = ((data?.content as string | null) ?? "").replace(/\s+/g, " ").trim();
  if (!text) return `${body} على رسالة`;
  return `${body} على: «${text.length > 60 ? `${text.slice(0, 60)}…` : text}»`;
}

/** A preview is a nicety; a slow upload must not hold up the reply itself. */
const THUMBNAIL_TIMEOUT_MS = 4_000;

async function storeQuoteThumbnail(
  conversationId: string,
  base64: string,
): Promise<StoredMediaSlot | null> {
  const upload = uploadBase64Media({
    restaurantId: KIARA_RESTAURANT_ID,
    conversationId,
    contentType: "image/jpeg",
    base64,
    originalFilename: null,
  }).catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), THUMBNAIL_TIMEOUT_MS);
  });
  const slot = await Promise.race([upload, timeout]);
  clearTimeout(timer);
  return slot?.storage_path ? slot : null;
}

/**
 * The quote above a reply. Kiara's own stored message wins, because the copy
 * inside the reply comes from the sender's phone and can be altered. That copy
 * is used only for an original Kiara never stored, and nothing here may fail
 * the reply: at worst the quote says the original is unavailable.
 */
async function replyToFor(
  conversationId: string,
  quoted: OpenWaQuoted,
  account: string,
): Promise<ReplyTo> {
  const found = await resolveReplyTo(conversationId, quoted.waMessageId, account).catch(
    () => null,
  );
  if (found?.message_id) return found;
  const thumbnail = quoted.thumbnail
    ? await storeQuoteThumbnail(conversationId, quoted.thumbnail)
    : null;
  return {
    external_id: quoted.waMessageId,
    message_id: null,
    role: quoted.fromMe === null ? null : quoted.fromMe ? "agent" : "customer",
    message_type: quoted.messageType,
    text: clipQuote(quoted.body),
    ...(thumbnail ? { media: [thumbnail] } : {}),
  };
}

/**
 * A file the engine held back because it was too big to send inline (Vercel
 * refuses requests over 4.5 MB, which lost every larger PDF and video). It is
 * fetched from the engine that sent the event, the one its ingest token named,
 * so the event itself never chooses where Kiara connects.
 */
async function storeHeldMedia(
  account: string,
  conversationId: string,
  mediaId: string,
  blob: { contentType: string; filename?: string | null; size?: number },
): Promise<StoredMediaSlot> {
  const engine = account === "openwa" ? ORDERS_ENGINE : engineConfigFor(account);
  if (!engine?.url || !engine.token) {
    console.error(`[openwa] held media but no engine configured for ${account}`);
    return {
      storage_path: null,
      content_type: blob.contentType,
      size_bytes: blob.size ?? null,
      original_filename: blob.filename ?? null,
      delivery_status: "failed",
      fetch_error: "engine not configured",
    };
  }
  const slot = await storeMediaFromUrl({
    restaurantId: KIARA_RESTAURANT_ID,
    conversationId,
    url: `${engine.url.replace(/\/+$/, "")}/media/${encodeURIComponent(mediaId)}`,
    contentType: blob.contentType,
    bearer: engine.token,
    originalFilename: blob.filename ?? null,
  });
  // The engine forgets the file once this request ends, so its address is no
  // use for a retry, and the slot is shown to staff clients.
  const stored: StoredMediaSlot = { ...slot, size_bytes: slot.size_bytes ?? blob.size ?? null };
  delete stored.source_url;
  return stored;
}

/** A driver or specialist is not "العميلة": quote them by their thread's name. */
async function fieldTeamName(conversationId: string): Promise<string> {
  try {
    const { data } = await getAdminSupabaseClient()
      .from("conversations")
      .select("customer_name")
      .eq("id", conversationId)
      .maybeSingle();
    return ((data?.customer_name as string | null) ?? "").trim() || "الفريق";
  } catch {
    return "الفريق";
  }
}

/** How long after the app records a send its own echo can still arrive. */
const ECHO_WINDOW_MS = 2 * 60_000;
/** Long enough for a send to finish writing its provider id onto the row. */
const ACK_RETRY_MS = 3_000;

/**
 * The engine echoes every message the number sends, including the ones this
 * app just sent. Those are already stored — but the WhatsApp id is written
 * only once the send call returns, and the echo can beat it here. Without
 * this, the dedupe above misses and the reply shows twice. Claim the app's
 * own pending row instead: same thread, same text, sent moments ago, no id yet.
 */
async function claimPendingAppSend(
  conversationId: string,
  waMessageId: string,
  body: string,
  account: string,
): Promise<boolean> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("messages")
    .select("id, content")
    .eq("conversation_id", conversationId)
    .eq("role", "agent")
    .is("external_message_sid", null)
    .eq("metadata->>source", "app")
    // Only a send that went out on this same number; a reply on the other
    // number in the same thread is a different message.
    .or(`sender_account.is.null,sender_account.eq.${account}`)
    .gte("created_at", new Date(Date.now() - ECHO_WINDOW_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(5);
  const pending = (data ?? []).find((row) => (row.content ?? "") === body);
  if (!pending) return false;
  const { data: claimed } = await admin
    .from("messages")
    .update({ external_message_sid: waMessageId })
    .eq("id", pending.id)
    .is("external_message_sid", null)
    .select("id");
  return Boolean(claimed?.length);
}

/**
 * Put a WhatsApp edit onto the stored message: the corrected text replaces
 * the old one, which is kept in `metadata.original_content` (first version
 * only, so a second edit doesn't lose it). Scoped to the engine's own number.
 */
async function applyEdit(
  event: Extract<OpenWaEvent, { type: "edit" }>,
  account: string,
): Promise<boolean> {
  const admin = getAdminSupabaseClient();
  const { data: row } = await admin
    .from("messages")
    .select("id, content, metadata")
    .eq("external_message_sid", event.waMessageId)
    .or(`sender_account.is.null,sender_account.eq.${account}`)
    .maybeSingle();
  if (!row) return false;
  const body = event.body.trim();
  if ((row.content ?? "") === body) return true;
  const metadata = (row.metadata as Record<string, unknown> | null) ?? {};
  const { error } = await admin
    .from("messages")
    .update({
      content: body,
      metadata: {
        ...metadata,
        original_content: metadata.original_content ?? row.content ?? "",
        edited_at: new Date((event.timestamp ?? Date.now() / 1000) * 1000).toISOString(),
      },
    })
    .eq("id", row.id);
  if (error) throw error;
  return true;
}

export async function POST(request: NextRequest) {
  const account = engineAccount(request);
  if (!account) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A customer-facing number takes in its customers' messages; the orders
  // number keeps its field-team-only rule below.
  const customerNumber = account !== "openwa";

  let event: OpenWaEvent;
  try {
    event = (await request.json()) as OpenWaEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!isOpenWaEvent(event)) {
    return NextResponse.json({ error: "Invalid OpenWA event" }, { status: 400 });
  }

  // An edit only rewrites a message this same number already stored, so it
  // needs none of the routing below: no row with that id here, nothing happens.
  if (event.type === "edit") {
    return NextResponse.json({ ok: true, edited: await applyEdit(event, account) });
  }

  // A rollback must not let the linked device replay into the active inbox.
  // Acks remain useful for messages already sent before the switch. The one
  // exception is the field team: their chats run on this number on purpose,
  // so their messages are taken in while customers who write here are not.
  await learnChatLid(event);

  let fieldTeamOnly = false;
  // Groups stay off on a customer-facing number, as on the Business number.
  if (customerNumber && event.type === "message" && event.chatJid?.trim().endsWith("@g.us")) {
    return NextResponse.json({ ok: true, standby: true });
  }
  if (!customerNumber && event.type !== "ack" && inboxProvider() !== "openwa") {
    if (!(await isFieldTeamEvent(event))) {
      // A message that names no phone and whose lid no thread knows yet cannot
      // be told apart from a customer's, so it is not taken in. Say so: a
      // driver's reply lost this way is otherwise invisible — the engine got a
      // 200, the office got nothing, and nobody can see why.
      if (event.type === "message" && !event.customerPhone && event.chatLid) {
        console.warn(
          `[openwa] unbound lid, message not stored: lid=${event.chatLid} fromMe=${event.fromMe} name=${event.customerName ?? ""} type=${event.messageType}`,
        );
      }
      return NextResponse.json({ ok: true, standby: true });
    }
    fieldTeamOnly = true;
  }

  // Delivery/read acks.
  if (event.type === "ack") {
    const { waMessageId, status } = event;
    const updated = await updateDeliveryStatus(waMessageId, status);
    // A receipt can outrun the send that caused it: the recipient's phone
    // answers within a second, while the send path is still writing this id
    // onto its row. That "delivered" then matched nothing and was lost, and a
    // message nobody went on to read stayed at one tick. Look once more, after
    // the reply, when the id is simply not there yet.
    if (
      !updated &&
      (status === "delivered" || status === "read") &&
      !(await hasMessageWithSid(waMessageId))
    ) {
      after(async () => {
        await new Promise((resolve) => setTimeout(resolve, ACK_RETRY_MS));
        await updateDeliveryStatus(waMessageId, status).catch(() => 0);
      });
    }
    return NextResponse.json({ ok: true });
  }

  // Typing indicators: resolved to a thread and fanned out, never stored.
  if (event.type === "presence") {
    const phone = normalizeE164(event.customerPhone ?? "");
    const lid = event.chatLid?.trim() || null;
    const conv = phone
      ? await findConversationByPhone(phone)
      : lid
        ? await findConversationByLid(lid)
        : null;
    if (conv) {
      await broadcastTyping({ conversationId: conv.id, state: event.state });
    }
    return NextResponse.json({ ok: true });
  }
  if (event.type !== "message") {
    return NextResponse.json({ error: "Unknown event type" }, { status: 400 });
  }

  // Idempotency: WA message id == external_message_sid. A known id means we
  // already stored it (including messages OUR app sent, which we record on send).
  if (await hasMessageWithSid(event.waMessageId)) {
    return NextResponse.json({ deduped: true });
  }

  const phone = normalizeE164(event.customerPhone ?? "");
  const chatLid = event.chatLid?.trim() || null;
  // A group addresses itself by jid; the phone on the event is whoever spoke
  // inside it, which is a participant and never the thread's address.
  const groupJid = event.chatJid?.trim().endsWith("@g.us")
    ? event.chatJid.trim()
    : null;
  if (!phone && !chatLid && !groupJid) {
    return NextResponse.json({ error: "Missing customerPhone" }, { status: 400 });
  }

  // pushName is only the customer's name on an inbound message; on fromMe it's
  // Kiara's own account name (the engine already nulls it, belt and braces here).
  const occurredAt = event.timestamp ? new Date(event.timestamp * 1000).toISOString() : undefined;
  let conv: { id: string; is_new?: boolean } | null = null;
  if (groupJid) {
    conv = await findOrCreateGroupConversation(groupJid, event.groupSubject, occurredAt);
  } else if (phone) {
    conv = await findOrCreateConversation(
      phone,
      event.fromMe ? null : event.customerName,
      occurredAt,
    );
    // Bind the lid to the thread while we still have the phone in hand.
    if (chatLid) await rememberChatLid(conv.id, chatLid);
  } else if (chatLid) {
    // Lid-only: a phone-app reply on a chat WhatsApp no longer labels with a
    // number. It belongs to whichever thread that lid was bound to.
    conv = await findConversationByLid(chatLid);
    if (!conv) {
      // Nothing to attach it to yet — the binding arrives with the customer's
      // next inbound message. Answer 200 so the engine doesn't retry forever.
      console.warn(`[openwa] unbound lid, message not stored: ${chatLid}`);
      return NextResponse.json({ ok: true, unresolved: "lid" });
    }
  }
  if (!conv) {
    return NextResponse.json({ error: "Unresolved chat" }, { status: 400 });
  }
  const conversationId = conv.id;

  if (event.fromMe && (await claimPendingAppSend(conversationId, event.waMessageId, event.body || "", account))) {
    return NextResponse.json({ deduped: true });
  }

  let messageType = event.messageType || "text";
  const mediaSlots: StoredMediaSlot[] = [];
  if (event.media?.length) {
    for (const blob of event.media) {
      mediaSlots.push(
        blob.mediaId
          ? await storeHeldMedia(account, conv.id, blob.mediaId, blob)
          : await uploadBase64Media({
              restaurantId: KIARA_RESTAURANT_ID,
              conversationId: conv.id,
              contentType: blob.contentType,
              base64: blob.base64 ?? "",
              originalFilename: blob.filename ?? null,
            })
      );
    }
    if (event.media[0]) {
      messageType = messageTypeFromContentType(event.media[0].contentType);
    }
  }

  const role: "customer" | "agent" = event.fromMe ? "agent" : "customer";
  const metadata: Record<string, unknown> = { provider: "openwa", sender_account: account };
  let body = event.body || "";
  if (messageType === "reaction" && event.reactionTo) {
    body = await quoteReaction(conversationId, body, event.reactionTo);
    metadata.reaction_to = event.reactionTo;
  }
  // A reaction already names its target in its own text.
  const quoted = messageType === "reaction" ? null : quotedFrom(event);
  if (quoted) {
    const replyTo = await replyToFor(conversationId, quoted, account);
    if (replyTo.role === "customer" && !replyTo.sender_name) {
      if (groupJid) replyTo.sender_name = "عضو في المجموعة";
      else if (fieldTeamOnly) replyTo.sender_name = await fieldTeamName(conversationId);
    }
    metadata.reply_to = replyTo;
  }
  if (event.location) metadata.location = event.location;
  if (mediaSlots.length) metadata.media = mediaSlots;
  if (event.fromMe) metadata.source = "whatsapp_app";
  // In a group the thread is the group, so the bubble has to carry its own
  // speaker — otherwise every inbound line looks like it came from one person.
  if (groupJid && !event.fromMe) {
    if (event.participantName) metadata.participant_name = event.participantName;
    if (phone) metadata.participant_phone = phone;
  }

  const messageId = await saveMessage({
    conversationId: conv.id,
    role,
    content: body,
    messageType,
    externalMessageSid: event.waMessageId,
    metadata,
    deliveryStatus: event.fromMe ? "sent" : "received",
    // Preserve the WhatsApp send time (epoch seconds) so backfilled history
    // interleaves correctly with live messages.
    createdAt: occurredAt,
    senderAccount: account,
  });

  // A concurrent delivery may win after our initial dedupe read.
  if (!messageId) return NextResponse.json({ deduped: true });

  await rememberConversationTransport(conv.id, "openwa");
  // A customer whose first ever message came to this number is answered from
  // it by default. Existing customers keep their saved choice (Meta unless
  // someone switched): replies never follow whichever number wrote last.
  if (customerNumber && !event.fromMe && conv.is_new) {
    await getAdminSupabaseClient()
      .from("conversations")
      .update({ reply_sender: account })
      .eq("id", conversationId)
      .is("reply_sender", null);
  }
  await bumpConversationActivity(conv.id, {
    inbound: !event.fromMe,
    occurredAt,
    incrementUnread: isLive(event.timestamp),
  });

  // A live inbound wakes the employee who owns the chat, or — when nobody has
  // claimed it yet — the whole team, so it does not sit unanswered.
  // Groups are left out: a staff room can produce fifty messages in a minute,
  // and an unclaimed thread notifies the whole team on every one of them.
  if (!event.fromMe && !groupJid && isLive(event.timestamp)) {
    after(() => notifyInboundInboxMessage(conversationId));
  }

  // fromMe + new id => sent from the phone app (our sends are deduped above).
  // Not for the field team: the orders number also sends their order
  // notifications, and each of those echoes back here as a phone-app send.
  if (event.fromMe && !fieldTeamOnly && isLive(event.timestamp)) {
    await markHandledOnWhatsApp(conv.id);
  }

  // Hand the message to the auto-reply bot off the response path — the engine
  // gets its 200 immediately and a slow model call can't stall ingestion. Live
  // inbound only: the pairing-time history backfill replays old messages
  // through this same endpoint, and answering a week-old question is worse
  // than staying quiet.
  // Groups are excluded outright: the assistant answers a customer asking a
  // question, and a staff group is a room full of people talking to each other.
  // Nor the field team: a driver saying "وصلت" is not a customer question.
  // A reaction, a shared location or a contact card asks nothing to answer.
  // Nor a customer-facing OpenWA number: the bot answers on the Business number.
  if (
    !customerNumber &&
    !event.fromMe &&
    !groupJid &&
    !fieldTeamOnly &&
    !NOTICE_TYPES.has(messageType) &&
    phone &&
    isLive(event.timestamp)
  ) {
    after(() =>
      runBotTurn({
        conversationId,
        customerPhone: phone,
        body: event.body || "",
      })
    );
  }

  return NextResponse.json({ ok: true, messageId, conversationId });
}
