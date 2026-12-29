/**
 * Server-side inbox interactions for Kiara: ownership (Take/Transfer/Release via
 * the shared atomic claim_conversation RPC), CS status, and agent replies
 * (through the transport layer). Callers must be authorized Kiara members —
 * the API routes enforce that; these helpers assume it and use the admin client.
 */
import { after } from "next/server";
import { randomUUID } from "crypto";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { KIARA_RESTAURANT_ID, type KiaraSession } from "@/lib/tenant";
import {
  customerProvider,
  inboxProvider,
  getCustomerSenderStatus,
  isProviderConfigured,
  transportErrorCode,
  transportFor,
} from "@/lib/transport";
import type { MessageLink, MessageTransport, OutboundQuote, SendResult } from "@/lib/transport/types";
import { nativeQuoteFor, type ReplyTarget } from "@/lib/reply-context";
import type { ReplyTo } from "@/lib/reply-quote";
import { getServiceWindow, isWindowClosedError } from "@/lib/transport/window";
import { inboxTransportFor, staffKindForConversation } from "@/lib/staff-threads";
import { resolveReplySender, transportForSender } from "@/lib/whatsapp-senders";
import {
  greetingName,
  renderTemplateBody,
  resolveComposerTemplate,
  templateVariable,
} from "@/lib/templates";
import {
  uploadBase64Media,
  downloadStoredMediaBase64,
  messageTypeFromContentType,
  maxMediaBytesForContentType,
  WHATSAPP_MEDIA_BUCKET,
  type StoredMediaSlot,
} from "@/lib/storage-media";
import type {
  BookingStage,
  CsStatus,
  ContactOutcome,
  AgentInfo,
  Conversation,
  ConversationSection,
} from "@/lib/types";

export type { CsStatus, AgentInfo };

/**
 * Deliver an already-recorded message and settle its status, after the HTTP
 * response has been sent. The provider call is the slowest thing on the send
 * path and nothing in the UI needs to wait for it — the message row already
 * exists, so the thread renders it immediately as "queued" and the UPDATE
 * streams the final status in over realtime.
 */
function deliverInBackground(
  messageId: string,
  conversationId: string,
  route: ReplyRoute,
  send: (
    transport: MessageTransport,
    options: { from: string | null },
  ) => Promise<SendResult>
): void {
  after(async () => {
    const admin = getAdminSupabaseClient();
    let sent = false;
    let providerId: string | null = null;
    // The number was chosen and checked before the row was written; delivery
    // uses exactly that one and never another.
    const { transport } = route;
    const configured = true;
    let failureMessage: string | null = null;
    let failureCode: string | null = null;
    if (configured) {
      try {
        const r = await send(transport, { from: route.from });
        providerId = r.providerMessageId || null;
        sent = true;
      } catch (error) {
        sent = false;
        failureMessage = error instanceof Error ? error.message : String(error);
        failureCode = transportErrorCode(error);
        console.error(
          `[send] ${transport.provider} media failed: ${failureMessage}`,
        );
      }
    }

    // Read metadata after delivery. Other actions (for example recording that
    // a reservation reminder was sent) may have updated it while the transport
    // request was in flight; writing the stale pre-send object would erase them.
    const { data: currentConversation } = await admin
      .from("conversations")
      .select("metadata")
      .eq("id", conversationId)
      .maybeSingle();
    const currentMetadata =
      (currentConversation?.metadata as Record<string, unknown> | null) ?? {};

    await Promise.all([
      admin
        .from("messages")
        .update({
          delivery_status: sent ? "sent" : configured ? "failed" : "queued",
          external_message_sid: providerId,
          error_message: failureMessage ? failureMessage.slice(0, 500) : null,
          external_error_code: failureCode,
          // Same value in both columns: dedupe and ack lookup keep using
          // external_message_sid, while the Twilio column becomes meaningful.
          ...(transport.provider === "twilio" && providerId
            ? { twilio_message_sid: providerId }
            : {}),
        })
        .eq("id", messageId),
      // Bump activity + clear "handled on WhatsApp" (now handled in-app).
      admin
        .from("conversations")
        .update({
          last_message_at: new Date().toISOString(),
          metadata: { ...currentMetadata, handled_on_whatsapp: false },
        })
        .eq("id", conversationId),
    ]);
  });
}

/**
 * Take = self-claim (atomic first-writer-wins via the shared RPC).
 * Uses the AUTHED client — claim_conversation validates auth.uid() is a member,
 * so it must run as the caller (the service-role client has no auth.uid()).
 */
export async function takeConversation(conversationId: string, teamMemberId: string) {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("claim_conversation", {
    p_conversation_id: conversationId,
    p_mode: "human",
    p_team_member_id: teamMemberId,
  });
  if (error) throw new Error(error.message);
  return data;
}

export class TakeoverError extends Error {
  constructor(
    public readonly code:
      | "TAKEOVER_MEMBER_REQUIRED"
      | "TAKEOVER_REASON_REQUIRED"
      | "TAKEOVER_NOT_NEEDED"
      | "TAKEOVER_OWNER_CHANGED",
  ) {
    super(code);
    this.name = "TakeoverError";
  }
}

const TAKEOVER_REASON_MIN = 3;
const TAKEOVER_REASON_MAX = 500;

/**
 * Employee takeover of a conversation another employee holds.
 *
 * The dedicated RPC verifies the caller is an active member, locks the row,
 * changes ownership and records both audit events in one transaction. Keeping
 * that operation in the database prevents two employees rescuing the same
 * absent colleague's thread at the same time.
 */
export async function takeOverConversation(input: {
  conversationId: string;
  session: KiaraSession;
  reason: string;
  expectedAssignee: string;
}): Promise<{ previousAssignee: string | null }> {
  const { conversationId, session, expectedAssignee } = input;
  const reason = input.reason.trim();

  if (!session.teamMemberId) {
    throw new TakeoverError("TAKEOVER_MEMBER_REQUIRED");
  }
  if (
    reason.length < TAKEOVER_REASON_MIN ||
    reason.length > TAKEOVER_REASON_MAX
  ) {
    throw new TakeoverError("TAKEOVER_REASON_REQUIRED");
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("take_over_conversation", {
    p_conversation_id: conversationId,
    p_expected_assignee: expectedAssignee,
    p_reason: reason,
  });
  if (error) {
    if (error.message.includes("takeover_reason_required")) {
      throw new TakeoverError("TAKEOVER_REASON_REQUIRED");
    }
    if (error.message.includes("takeover_not_needed")) {
      throw new TakeoverError("TAKEOVER_NOT_NEEDED");
    }
    if (error.message.includes("takeover_owner_changed")) {
      throw new TakeoverError("TAKEOVER_OWNER_CHANGED");
    }
    if (error.message.includes("not_a_team_member")) {
      throw new TakeoverError("TAKEOVER_MEMBER_REQUIRED");
    }
    throw new Error(error.message);
  }

  return { previousAssignee: typeof data === "string" ? data : null };
}

/**
 * Hand a held conversation to a named active colleague.
 *
 * This is deliberately not claim_conversation(p_force := true): that branch is
 * an admin override. The dedicated RPC lets the current assignee hand off her
 * own thread, while keeping validation, the ownership change and its audit
 * record in one transaction.
 */
export async function transferConversation(
  conversationId: string,
  targetTeamMemberId: string
) {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.rpc("transfer_conversation", {
    p_conversation_id: conversationId,
    p_target_team_member_id: targetTeamMemberId,
  });
  if (error) throw new Error(error.message);
  return data;
}

/** Clear the unread badge when an agent opens the thread. */
export async function markConversationRead(conversationId: string) {
  const { error } = await getAdminSupabaseClient()
    .from("conversations")
    .update({ unread_count: 0 })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) throw new Error(error.message);
}

/** Release = back to the shared queue (unassigned). */
export async function releaseConversation(conversationId: string) {
  const { error } = await getAdminSupabaseClient()
    .from("conversations")
    .update({ handler_mode: "unassigned", assigned_to: null, assigned_at: null })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) throw new Error(error.message);
}

export type ReleasedConversation = {
  id: string;
  previousAssignee: string;
};

/**
 * Return every held conversation in a scope to the shared queue.
 *
 * The database function locks the matching rows and clears both ownership and
 * exclusive routing in one statement. Clearing `metadata.routed_to` matters at
 * shift end: otherwise the next customer message would still be visible only
 * to the employee who has gone home, even though `assigned_to` was cleared.
 * A null target means every employee in the Kiara tenant.
 */
export async function releaseAssignedConversations(
  targetTeamMemberId: string | null,
): Promise<ReleasedConversation[]> {
  const { data, error } = await getAdminSupabaseClient().rpc(
    "release_assigned_conversations",
    {
      p_restaurant_id: KIARA_RESTAURANT_ID,
      p_team_member_id: targetTeamMemberId,
    },
  );
  if (error) throw new Error(error.message);

  return (data ?? []).map((row: {
    conversation_id: string;
    previous_assignee: string;
  }) => ({
    id: row.conversation_id as string,
    previousAssignee: row.previous_assignee as string,
  }));
}

/**
 * Name the customer by hand. WhatsApp only ever gives us whatever display name
 * the sender set — often nothing, sometimes "ا" — while staff know exactly who
 * these people are. Null clears it, and the inbox falls back to the number.
 *
 * Unlike the ingest path, this overwrites: it's a deliberate correction.
 */
export async function setCustomerName(conversationId: string, name: string | null) {
  const { error } = await getAdminSupabaseClient()
    .from("conversations")
    .update({ customer_name: name })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) throw new Error(error.message);
}

/** Set Kiara CS status; mirrors the DB status column to satisfy its CHECK. */
export async function setCsStatus(conversationId: string, csStatus: CsStatus) {
  const admin = getAdminSupabaseClient();
  const { data, error: readError } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  const metadata = {
    ...((data?.metadata as Record<string, unknown>) ?? {}),
    cs_status: csStatus,
  };
  const dbStatus = csStatus === "resolved" ? "resolved" : "active";
  const { error } = await admin
    .from("conversations")
    .update({ metadata, status: dbStatus })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) throw new Error(error.message);
}

/**
 * Close a contact attempt with an explicit result. This is deliberately not a
 * label or assignment state: reports need one unambiguous outcome and the
 * timestamp at which the employee finished the attempt.
 */
export async function setContactOutcome(
  conversationId: string,
  outcome: ContactOutcome | null,
) {
  const admin = getAdminSupabaseClient();
  const { data, error: readError } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (readError) throw new Error(readError.message);

  const metadata = { ...((data?.metadata as Record<string, unknown>) ?? {}) };
  if (outcome) {
    metadata.contact_outcome = outcome;
    metadata.contact_outcome_at = new Date().toISOString();
    metadata.cs_status = "resolved";
  } else {
    delete metadata.contact_outcome;
    delete metadata.contact_outcome_at;
  }

  const { error } = await admin
    .from("conversations")
    .update({ metadata, ...(outcome ? { status: "resolved" } : {}) })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) throw new Error(error.message);
}

/**
 * Set the operational booking stage without a schema migration. The final
 * stage resolves the conversation; moving to any earlier stage reopens it.
 */
export async function setBookingStage(
  conversationId: string,
  bookingStage: BookingStage
) {
  const admin = getAdminSupabaseClient();
  const { data, error: readError } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  const completed = bookingStage === "completed";
  const metadata = {
    ...((data?.metadata as Record<string, unknown>) ?? {}),
    booking_stage: bookingStage,
    cs_status: completed ? "resolved" : "open",
  };
  const { error } = await admin
    .from("conversations")
    .update({ metadata, status: completed ? "resolved" : "active" })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
  if (error) throw new Error(error.message);
}

/** Read-modify-write one key of a conversation's metadata. Owner-only callers. */
async function patchMetadata(
  conversationId: string,
  patch: Record<string, unknown>
): Promise<Conversation | null> {
  const admin = getAdminSupabaseClient();
  const { data, error: readError } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  const metadata = { ...((data?.metadata as Record<string, unknown>) ?? {}), ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === null) delete metadata[k];

  const { data: updated, error } = await admin
    .from("conversations")
    .update({ metadata })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .select(
      "id, restaurant_id, customer_phone, customer_name, status, started_at, last_message_at, last_inbound_at, handler_mode, assigned_to, unread_count, metadata"
    )
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (updated as Conversation) ?? null;
}

/** Tag the chat with the desk that handles it (الطلبات / الردود). Owner-only. */
export async function setConversationSection(
  conversationId: string,
  section: ConversationSection | null
) {
  return patchMetadata(conversationId, { section });
}

/**
 * Route a chat exclusively to one employee — nobody else sees it or is notified
 * about it (lib/conversation-meta.ts). Routing also assigns the chat to them so
 * it lands under "لي" with their name on it; un-routing leaves ownership alone,
 * since the assignee is usually still the right person to answer.
 *
 * Writes with the admin client on purpose: the owner may have no team_members
 * row of their own, so the claim RPC (which needs the caller's member id) is
 * not an option here.
 */
export async function setConversationRouting(
  conversationId: string,
  targetTeamMemberId: string | null
) {
  const conversation = await patchMetadata(conversationId, {
    routed_to: targetTeamMemberId,
  });
  if (!targetTeamMemberId) return conversation;

  const { data, error } = await getAdminSupabaseClient()
    .from("conversations")
    .update({
      assigned_to: targetTeamMemberId,
      handler_mode: "human",
      assigned_at: new Date().toISOString(),
    })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .select(
      "id, restaurant_id, customer_phone, customer_name, status, started_at, last_message_at, last_inbound_at, handler_mode, assigned_to, unread_count, metadata"
    )
    .maybeSingle();
  if (error) throw new Error(error.message);
  return ((data as Conversation) ?? conversation) ?? null;
}

/**
 * Deliver a text reply, honouring the 24-hour service window.
 *
 * Inside the window this is an ordinary send. Outside it Meta will deliver
 * nothing but an approved template, so the agent's own words cannot go out at
 * all. Nothing is sent in her place: the message is marked undelivered with
 * the reason attached, and she reopens the window by choosing a template
 * herself. The inbox already renders `undelivered` distinctly, so the agent
 * can see their text did not land instead of assuming it did.
 */
function deliverTextReply(params: {
  messageId: string;
  conversationId: string;
  toE164: string;
  customerName: string | null;
  body: string;
  quoted: OutboundQuote | null;
  link?: MessageLink;
  route: ReplyRoute;
}): void {
  after(async () => {
    const admin = getAdminSupabaseClient();
    // Chosen and checked before the row was written; never swapped here.
    const { transport } = params.route;
    const configured = true;
    const sendOptions = { from: params.route.from, quoted: params.quoted, link: params.link };

    let status = "queued";
    let providerId: string | null = null;
    // Why a send did not happen is the whole story when one does not, and it
    // used to be thrown away here — leaving a red tick in the inbox and no way
    // to tell a closed window from a bad credential without reading Twilio's
    // console. The columns for this already existed.
    let failureMessage: string | null = null;
    let failureCode: string | null = null;
    const extra: Record<string, unknown> = {};

    const markWindowClosed = () => {
      status = "undelivered";
      extra.window_closed = true;
      extra.reason = "WINDOW_CLOSED";
      failureMessage =
        "نافذة الـ٢٤ ساعة مغلقة — لم تصل الرسالة. أرسلي قالبًا معتمدًا لفتح المحادثة.";
    };

    if (configured) {
      // Only the Business Platform enforces a window; a linked device does not.
      const windowOpen =
        !params.route.enforcesWindow ||
        (await getServiceWindow(params.conversationId)).open;

      if (!windowOpen) {
        markWindowClosed();
      } else {
        try {
          const r = await transport.sendText(
            params.toE164,
            params.body,
            sendOptions,
          );
          providerId = r.providerMessageId || null;
          status = "sent";
        } catch (error) {
          // The window can shut between the check and the send.
          if (isWindowClosedError(error)) {
            markWindowClosed();
            failureCode = transportErrorCode(error);
          } else {
            status = "failed";
            failureMessage =
              error instanceof Error ? error.message : String(error);
            failureCode = transportErrorCode(error);
            console.error(
              `[send] ${transport.provider} reply failed: ${failureMessage}`,
            );
          }
        }
      }
    }

    const { data: currentMessage } = await admin
      .from("messages")
      .select("metadata")
      .eq("id", params.messageId)
      .maybeSingle();
    const currentMeta =
      (currentMessage?.metadata as Record<string, unknown> | null) ?? {};

    const { data: currentConversation } = await admin
      .from("conversations")
      .select("metadata")
      .eq("id", params.conversationId)
      .maybeSingle();
    const convMeta =
      (currentConversation?.metadata as Record<string, unknown> | null) ?? {};

    await Promise.all([
      admin
        .from("messages")
        .update({
          delivery_status: status,
          external_message_sid: providerId,
          ...(transport.provider === "twilio" && providerId
            ? { twilio_message_sid: providerId }
            : {}),
          error_message: failureMessage ? failureMessage.slice(0, 500) : null,
          external_error_code: failureCode,
          metadata: { ...currentMeta, ...extra },
        })
        .eq("id", params.messageId),
      admin
        .from("conversations")
        .update({
          last_message_at: new Date().toISOString(),
          metadata: { ...convMeta, handled_on_whatsapp: false },
        })
        .eq("id", params.conversationId),
    ]);
  });
}

/** Which number a reply leaves from, settled before the message is recorded. */
type ReplyRoute = {
  /** Stored on the message: a `whatsapp_senders` id, or `openwa` for the orders number. */
  senderId: string;
  transport: MessageTransport;
  /** The Business number she wrote to; only the Business Platform uses it. */
  from: string | null;
  enforcesWindow: boolean;
};

/** Who is replying, and the number they had selected in the composer. */
export type ReplySender = {
  email: string | null;
  teamMemberId?: string | null;
  /** team_members.role; absent only for system-initiated sends. */
  role?: string;
  /** The sender the composer showed. Validated here, never trusted. */
  senderAccountId?: string | null;
};

/**
 * Driver and specialist threads always answer from the orders number, as
 * before. Customer threads answer from the sender the employee chose (or the
 * conversation's saved one, or Meta), after checking it exists, is on, is
 * hers to use and can send right now. A failure throws `SenderError` and
 * nothing is recorded or sent from any other number.
 */
async function routeReply(
  conversationId: string,
  conversation: { metadata: unknown; reply_sender: string | null },
  sender: ReplySender,
): Promise<ReplyRoute> {
  if (await staffKindForConversation(conversationId)) {
    return {
      senderId: "openwa",
      transport: await inboxTransportFor(conversationId),
      from: null,
      enforcesWindow: false,
    };
  }
  const row = await resolveReplySender({
    requested: sender.senderAccountId,
    saved: conversation.reply_sender,
    role: sender.role,
  });
  const transport = transportForSender(row);
  // The number she wrote to, recorded from the inbound message itself.
  const waNumber =
    ((conversation.metadata as Record<string, unknown> | null)?.wa_number as string | undefined) ?? null;
  return {
    senderId: row.id,
    transport,
    from: row.provider === "meta" ? waNumber : null,
    enforcesWindow: transport.provider !== "openwa" && isProviderConfigured(transport.provider),
  };
}

/** Send an agent reply through the transport layer; records it either way. */
export async function sendReply(
  conversationId: string,
  sender: ReplySender,
  body: string,
  clientRequestId: string = randomUUID(),
  /** The message being answered, from `loadReplyTarget`. */
  replyTarget?: ReplyTarget | null,
  /** The link `body` ends with, shown as a button where the number can. */
  link?: MessageLink,
): Promise<{ messageId: string | null; sent: boolean }> {
  const admin = getAdminSupabaseClient();
  const { data: conv } = await admin
    .from("conversations")
    .select("id, customer_phone, customer_name, metadata, reply_sender")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (!conv) throw new Error("Conversation not found");

  const route = await routeReply(conversationId, {
    metadata: conv.metadata,
    reply_sender: (conv.reply_sender as string | null) ?? null,
  }, sender);

  let replyTo: ReplyTo | null = replyTarget?.replyTo ?? null;
  // The orders number carries only the field team, who are not "العميلة".
  if (replyTo?.role === "customer" && !replyTo.sender_name && route.senderId === "openwa") {
    replyTo = {
      ...replyTo,
      sender_name: ((conv.customer_name as string | null) ?? "").trim() || "الفريق",
    };
  }

  const { data: msg, error } = await admin
    .from("messages")
    .insert({
      conversation_id: conversationId,
      role: "agent",
      content: body,
      message_type: "text",
      sender_account: route.senderId,
      metadata: {
        source: "app",
        sent_by_email: sender.email,
        // Also on the column; the apps read it from here.
        sender_account: route.senderId,
        ...(replyTo ? {
          reply_to: replyTo,
          replied_to_message_id: replyTo.message_id,
        } : {}),
        // Only where she gets a button; elsewhere the address is in the text.
        ...(link && route.transport.provider === "meta" ? { link } : {}),
      },
      // Stable attribution for per-employee reporting; the email in metadata
      // is only a human-readable fallback.
      sender_team_member_id: sender.teamMemberId ?? null,
      channel: "whatsapp",
      delivery_status: "queued",
      client_request_id: clientRequestId,
    })
    .select("id")
    .single();
  if (error?.code === "23505") {
    const { data: existing, error: existingError } = await admin
      .from("messages")
      .select("id")
      .eq("conversation_id", conversationId)
      .eq("client_request_id", clientRequestId)
      .maybeSingle();
    if (existingError || !existing?.id) {
      throw new Error(existingError?.message ?? "Unable to resolve duplicate reply");
    }
    return { messageId: existing.id as string, sent: false };
  }
  if (error) throw new Error(`Failed to record reply: ${error.message}`);

  const messageId = msg!.id as string;
  deliverTextReply({
    messageId,
    conversationId,
    toE164: conv.customer_phone as string,
    customerName: (conv.customer_name as string | null) ?? null,
    body,
    quoted: nativeQuoteFor(replyTarget, {
      senderId: route.senderId,
      provider: route.transport.provider,
    }),
    link,
    route,
  });

  return { messageId, sent: false };
}

/**
 * Send an approved template.
 *
 * The only way to reach a customer who has not written in the last 24 hours —
 * including one who has never written at all, which is the whole point of
 * being able to start a conversation from the app.
 *
 * Unlike a free-form reply this is sent inline rather than in the background:
 * a template send is deliberate, the employee has just filled its variables in
 * and is watching, and a failure she cannot see would leave her believing a
 * customer was contacted when she was not.
 */
export async function sendTemplateReply(
  conversationId: string,
  sender: { email: string | null; teamMemberId?: string | null },
  key: string,
  variables: Record<string, string>,
): Promise<{ messageId: string | null; sent: boolean; error: string | null }> {
  if (inboxProvider() === "openwa") {
    throw new Error("القوالب المعتمدة متوقفة مؤقتًا. يمكنك إرسال رسالة نصية مباشرة عبر واتساب المرتبط.");
  }
  // A template is a paid Business message whose only purpose is reopening the
  // 24-hour window. Field-team threads run on the orders number, which has no
  // window, so sending one here would only spend money to say less.
  if (await staffKindForConversation(conversationId)) {
    throw new Error(
      "محادثات السائقين والأخصائيات تُرسل من رقم الطلبات بدون قيد الـ24 ساعة — اكتبي الرسالة مباشرة، لا حاجة لقالب.",
    );
  }
  const admin = getAdminSupabaseClient();
  const { data: conv } = await admin
    .from("conversations")
    .select("id, customer_phone, customer_name, metadata")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (!conv) throw new Error("Conversation not found");

  const spec = await resolveComposerTemplate(key);
  const contentSid = spec.contentSid;
  // Sanitise here rather than trusting the caller: a newline inside a variable
  // is rejected by Meta at send time, far from whoever typed it.
  const clean: Record<string, string> = {};
  for (const variable of spec.variables) {
    const raw = variables[variable.key] ?? "";
    const value =
      variable.prefill === "customer_name" && !raw.trim()
        ? greetingName(conv.customer_name as string | null)
        : templateVariable(raw, variable.maxLength ?? 512);
    if (!value) throw new Error(`الحقل «${variable.label}» مطلوب.`);
    clean[variable.key] = value;
  }

  // Templates always use the currently selected Business Platform provider.
  // The feature flag changes only after the Meta path has been verified, so a
  // deployment can contain both adapters without moving live traffic.
  const provider = customerProvider();
  if (!isProviderConfigured(provider)) {
    throw new Error("رقم واتساب الأعمال غير مُهيّأ للإرسال.");
  }
  const transport = transportFor(provider);
  // Deliberately no `from`: a template comes from the Business number itself
  // (TWILIO_WHATSAPP_FROM). The conversation's stored wa_number is only ever the
  // old linked-device number for these threads, which is not a Twilio sender.

  let providerId: string | null = null;
  let failure: string | null = null;
  try {
    const result = await transport.sendTemplate(
      conv.customer_phone as string,
      contentSid,
      clean,
    );
    providerId = result.providerMessageId || null;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    console.error(`[template] ${key} failed: ${failure}`);
  }

  // Recorded either way, and with the text the customer actually sees — a
  // thread full of bubbles reading "template sent" tells the next employee
  // nothing about what this customer has already been told.
  const { data: msg } = await admin
    .from("messages")
    .insert({
      conversation_id: conversationId,
      role: "agent",
      content: renderTemplateBody(spec.body, clean),
      message_type: "text",
      metadata: {
        source: "app",
        sent_by_email: sender.email,
        template: { key, contentSid, variables: clean, buttons: spec.buttons },
      },
      sender_team_member_id: sender.teamMemberId ?? null,
      channel: "whatsapp",
      delivery_status: failure ? "failed" : "sent",
      external_message_sid: providerId,
      ...(transport.provider === "twilio" && providerId
        ? { twilio_message_sid: providerId }
        : {}),
      error_message: failure ? failure.slice(0, 500) : null,
      external_error_code: transportErrorCode(failure ? new Error(failure) : null),
    })
    .select("id")
    .single();

  if (!failure) {
    // A template just went out over the Business number, so this thread is now
    // on the selected Business Platform provider. Her own reply will confirm
    // this too, but staff should not have to wait for it.
    const meta = (conv.metadata as Record<string, unknown> | null) ?? {};
    const senderNumber = getCustomerSenderStatus().number;
    await admin
      .from("conversations")
      .update({
        last_message_at: new Date().toISOString(),
        metadata: {
          ...meta,
          transport: provider,
          ...(senderNumber ? { wa_number: senderNumber } : {}),
        },
      })
      .eq("id", conversationId);
  }

  return {
    messageId: (msg?.id as string) ?? null,
    sent: !failure,
    error: failure,
  };
}

/**
 * Send an image, video, document, or voice note. The file is stored in our
 * bucket first so the thread renders it even if the WhatsApp send fails.
 */
export async function sendMediaReply(
  conversationId: string,
  sender: ReplySender,
  file:
    | { buffer: Buffer; contentType: string; filename: string | null }
    | {
        storagePath: string;
        sizeBytes: number;
        contentType: string;
        filename: string | null;
      },
  caption: string,
  options: { ptt?: boolean; clientRequestId?: string; link?: MessageLink } = {},
): Promise<{ messageId: string | null; sent: boolean }> {
  const admin = getAdminSupabaseClient();
  const { data: conv } = await admin
    .from("conversations")
    .select("id, customer_phone, metadata, reply_sender")
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .maybeSingle();
  if (!conv) throw new Error("Conversation not found");

  const clientRequestId = options.clientRequestId ?? randomUUID();
  const { data: alreadyRecorded, error: lookupError } = await admin
    .from("messages")
    .select("id")
    .eq("conversation_id", conversationId)
    .eq("client_request_id", clientRequestId)
    .maybeSingle();
  if (lookupError) throw new Error(lookupError.message);
  if (alreadyRecorded?.id) {
    return { messageId: alreadyRecorded.id as string, sent: false };
  }

  const normalizedContentType = file.contentType
    .toLowerCase()
    .split(";")[0]
    .trim();
  if (
    normalizedContentType.startsWith("video/") &&
    normalizedContentType !== "video/mp4"
  ) {
    throw new Error("صيغة الفيديو غير مدعومة. اختاري فيديو MP4.");
  }
  const sizeLimit = maxMediaBytesForContentType(normalizedContentType);
  let base64 = "";
  let slot: StoredMediaSlot;
  if ("buffer" in file) {
    if (file.buffer.byteLength > sizeLimit) {
      throw new Error(
        `الملف أكبر من الحد المسموح (${sizeLimit / (1024 * 1024)} ميجابايت)`,
      );
    }
    base64 = file.buffer.toString("base64");
    slot = await uploadBase64Media({
      restaurantId: KIARA_RESTAURANT_ID,
      conversationId,
      contentType: normalizedContentType,
      base64,
      originalFilename: file.filename,
    });
  } else {
    const expectedPrefix = `${KIARA_RESTAURANT_ID}/${conversationId}/`;
    if (!file.storagePath.startsWith(expectedPrefix)) {
      throw new Error("مسار الملف غير صالح لهذه المحادثة");
    }
    const { data: stored, error: storedError } = await admin.storage
      .from(WHATSAPP_MEDIA_BUCKET)
      .info(file.storagePath);
    if (storedError || !stored) {
      throw new Error("لم يكتمل رفع الملف. حاولي مرة أخرى.");
    }
    const actualSize = stored.size ?? file.sizeBytes;
    const storedContentType = (stored.contentType || normalizedContentType)
      .toLowerCase()
      .split(";")[0]
      .trim();
    if (actualSize <= 0 || actualSize > sizeLimit) {
      throw new Error(
        `الملف أكبر من الحد المسموح (${sizeLimit / (1024 * 1024)} ميجابايت)`,
      );
    }
    if (storedContentType !== normalizedContentType) {
      throw new Error("نوع الملف المرفوع لا يطابق الملف المحدد");
    }
    slot = {
      storage_path: file.storagePath,
      content_type: normalizedContentType,
      size_bytes: actualSize,
      original_filename: file.filename,
      delivery_status: "stored",
    };
  }

  const messageType = options.ptt
    ? "voice"
    : messageTypeFromContentType(normalizedContentType);

  const route = await routeReply(conversationId, {
    metadata: conv.metadata,
    reply_sender: (conv.reply_sender as string | null) ?? null,
  }, sender);

  const { data: msg, error } = await admin
    .from("messages")
    .insert({
      conversation_id: conversationId,
      role: "agent",
      content: caption || "",
      message_type: messageType,
      sender_account: route.senderId,
      metadata: {
        source: "app",
        sent_by_email: sender.email,
        sender_account: route.senderId,
        media: [slot],
        ...(options.ptt ? { voice_note: true } : {}),
        ...(options.link && route.transport.provider === "meta" ? { link: options.link } : {}),
      },
      sender_team_member_id: sender.teamMemberId ?? null,
      channel: "whatsapp",
      delivery_status: "queued",
      client_request_id: clientRequestId,
    })
    .select("id")
    .single();
  if (error?.code === "23505") {
    const { data: existing, error: existingError } = await admin
      .from("messages")
      .select("id")
      .eq("conversation_id", conversationId)
      .eq("client_request_id", clientRequestId)
      .maybeSingle();
    if (existingError || !existing?.id) {
      throw new Error(existingError?.message ?? "Unable to resolve duplicate media send");
    }
    return { messageId: existing.id as string, sent: false };
  }
  if (error) throw new Error(`Failed to record media message: ${error.message}`);

  const messageId = msg!.id as string;
  deliverInBackground(messageId, conversationId, route, async (transport, sendOptions) =>
    transport.sendMedia(conv.customer_phone as string, {
      // A phone upload arrives as a storage path with no bytes. The Business
      // providers fetch it themselves; the orders number needs the bytes.
      base64:
        base64 || transport.provider !== "openwa"
          ? base64
          : await downloadStoredMediaBase64(
              slot.storage_path ?? "(media was never stored)",
            ),
      contentType: normalizedContentType,
      filename: file.filename ?? undefined,
      caption: caption || undefined,
      ptt: options.ptt,
      link: options.link,
      // Twilio fetches media rather than accepting bytes; the copy stored
      // above is what it fetches. OpenWA ignores this and uses base64.
      storagePath: slot.storage_path,
    }, sendOptions)
  );

  return { messageId, sent: false };
}

/**
 * Active Kiara agents for routing/ownership pickers.
 *
 * Names live on `team_members`, so the Inbox does not need one Auth Admin
 * request per employee. API consumers that still need email fallbacks can opt
 * in explicitly.
 */
export async function listAgents(
  options: { includeEmails?: boolean } = {}
): Promise<AgentInfo[]> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("team_members")
    .select("id, user_id, role, full_name, is_active")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("is_active", true)
    .order("created_at");
  const rows = data ?? [];
  return Promise.all(
    rows.map(async (a) => {
      let email: string | null = null;
      if (options.includeEmails) {
        try {
          const u = await admin.auth.admin.getUserById(a.user_id as string);
          email = u.data.user?.email ?? null;
        } catch {
          /* ignore */
        }
      }
      const fullName = ((a.full_name as string) || "").trim();
      return {
        id: a.id as string,
        role: a.role as string,
        email,
        fullName: fullName || null,
        isActive: Boolean(a.is_active),
      };
    })
  );
}
