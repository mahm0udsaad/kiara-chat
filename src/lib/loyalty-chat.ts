import "server-only";
import { randomUUID } from "node:crypto";
import { replyDenialFor } from "@/lib/conversation-reply-access";
import { isGroupConversation } from "@/lib/conversation-meta";
import { getConversationById } from "@/lib/inbox";
import { sendMediaReply, sendReply, type ReplySender } from "@/lib/interactions";
import {
  LoyaltyError,
  cardLink,
  findCardByPhone,
  getLoyaltySettings,
  getOrCreateCard,
  type LoyaltyActor,
} from "@/lib/loyalty";
import type { LoyaltyResult } from "@/lib/loyalty-api";
import {
  LOYALTY_BUTTON_INVITE,
  LOYALTY_BUTTON_UPDATE,
  LOYALTY_CHAT_TEXT_MAX,
} from "@/lib/loyalty-types";
import { invitePng } from "@/lib/loyalty-wallet";
import { staffKindForConversation } from "@/lib/staff-threads";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { getServiceWindow } from "@/lib/transport/window";
import { resolveReplySender, SenderError } from "@/lib/whatsapp-senders";
import { parseSenderId } from "@/lib/whatsapp-senders-core";

/**
 * The loyalty card inside a chat: the invite (logo picture, the text staff
 * approved, her personal link) and, for a customer without Wallet, the stamp
 * update as an ordinary message.
 *
 * The body is sent exactly as approved. The only thing added is the link: a
 * button from the Business number, a last line from a linked one. Both
 * composers show which, as an automatic addition.
 */

export interface LoyaltyChatSession extends LoyaltyActor {
  email: string | null;
  role: "admin" | "agent";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const fail = (status: number, code: string, message: string): LoyaltyResult => ({
  status,
  body: { error: { code, message } },
});

export async function loyaltyChatSend(
  conversationId: string,
  input: unknown,
  session: LoyaltyChatSession,
): Promise<LoyaltyResult> {
  const body = (input ?? {}) as {
    kind?: unknown;
    body?: unknown;
    senderAccountId?: unknown;
    idempotencyKey?: unknown;
  };
  const kind = body.kind;
  if (kind !== "invite" && kind !== "update") return fail(400, "BAD_ACTION", "إجراء غير معروف");
  const text = String(body.body ?? "").trim();
  if (!text) return fail(400, "EMPTY_MESSAGE", "اكتبي نص الرسالة");
  if (text.length > LOYALTY_CHAT_TEXT_MAX) {
    return fail(400, "MESSAGE_TOO_LONG", `الرسالة حتى ${LOYALTY_CHAT_TEXT_MAX} حرفاً`);
  }
  const clientRequestId =
    typeof body.idempotencyKey === "string" && UUID.test(body.idempotencyKey)
      ? body.idempotencyKey
      : randomUUID();

  try {
    // The same gate as an ordinary reply: she must see the chat and hold it.
    const conversation = await getConversationById(conversationId, {
      isAdmin: session.role === "admin",
      teamMemberId: session.teamMemberId,
    });
    if (!conversation) return fail(404, "CONVERSATION_NOT_FOUND", "المحادثة غير موجودة");
    if (isGroupConversation(conversation) || (await staffKindForConversation(conversationId))) {
      return fail(409, "NOT_A_CUSTOMER", "بطاقة الولاء لمحادثات العميلات فقط");
    }
    const denial = replyDenialFor(conversation, session);
    if (denial) return fail(denial.status, denial.code, denial.message);

    const settings = await getLoyaltySettings();
    if (kind === "invite" && !settings.enabled) {
      return fail(409, "LOYALTY_DISABLED", "برنامج الولاء متوقف من الإعدادات");
    }

    // A retry of a send that already landed: answer with that message.
    const { data: earlier } = await getAdminSupabaseClient()
      .from("messages")
      .select("id")
      .eq("conversation_id", conversationId)
      .eq("client_request_id", clientRequestId)
      .maybeSingle();
    if (earlier?.id) return { status: 202, body: { messageId: earlier.id as string } };

    // Checked here so she learns now, not from a red mark in the chat later.
    const { data: saved } = await getAdminSupabaseClient()
      .from("conversations")
      .select("reply_sender")
      .eq("id", conversationId)
      .eq("restaurant_id", KIARA_RESTAURANT_ID)
      .maybeSingle();
    const senderAccountId = parseSenderId(body.senderAccountId);
    const number = await resolveReplySender({
      requested: senderAccountId,
      saved: (saved?.reply_sender as string | null) ?? null,
      role: session.role,
    });
    if (number.provider === "meta" && !(await getServiceWindow(conversationId)).open) {
      return fail(
        409,
        "WINDOW_CLOSED",
        "مرّت ٢٤ ساعة على آخر رسالة من العميلة، وواتساب لا يسمح بهذه الرسالة الآن. أرسلي قالباً معتمداً أو اعرضي لها رمز QR.",
      );
    }

    const card =
      kind === "invite"
        ? await getOrCreateCard(conversation.customer_phone, conversation.customer_name ?? null, session)
        : await findCardByPhone(conversation.customer_phone);
    if (!card) return fail(404, "LOYALTY_CARD_NOT_FOUND", "البطاقة غير موجودة");

    const sender: ReplySender = {
      email: session.email,
      teamMemberId: session.teamMemberId,
      role: session.role,
      senderAccountId: number.id,
    };
    const link = {
      label: kind === "invite" ? LOYALTY_BUTTON_INVITE : LOYALTY_BUTTON_UPDATE,
      url: cardLink(card.public_token),
    };
    const message = `${text}\n${link.url}`;

    if (kind === "update") {
      const sent = await sendReply(conversationId, sender, message, clientRequestId, null, link);
      return { status: 202, body: { messageId: sent.messageId } };
    }

    const sent = await sendMediaReply(
      conversationId,
      sender,
      {
        buffer: await invitePng(settings),
        contentType: "image/png",
        filename: "kiara-loyalty.png",
      },
      message,
      { clientRequestId, link },
    );
    const { error } = await getAdminSupabaseClient().from("loyalty_events").insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      card_id: card.id,
      kind: "invited",
      actor_user_id: session.userId,
      actor_team_member_id: session.teamMemberId,
    });
    if (error) console.error("[loyalty] invite event not recorded", error);
    return { status: 202, body: { messageId: sent.messageId } };
  } catch (error) {
    if (error instanceof SenderError) return fail(error.status, error.code, error.message);
    if (error instanceof LoyaltyError) return fail(409, error.code, error.message);
    console.error("[loyalty] chat send failed", error);
    return fail(500, "LOYALTY_SEND_FAILED", "تعذّر إرسال الرسالة");
  }
}
