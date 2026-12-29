/**
 * Server-side write path for Kiara conversations/messages. Used by the OpenWA
 * ingest webhook (a trusted server-to-server call, so it uses the service-role
 * client and is always pinned to Kiara's tenant). Mirrors the parent app's
 * findOrCreate + saveMessage, keyed on the WhatsApp message id.
 */
import { statusesReplaceableBy } from "@/lib/delivery-status";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";
import { canonicalPhone } from "@/lib/phone";

/**
 * A WhatsApp display name worth storing: not blank, not just the phone number
 * (some clients set pushName to the msisdn), and short enough to be a name.
 */
function usableCustomerName(
  name: string | null | undefined,
  customerPhone: string
): string | null {
  const trimmed = (name ?? "").trim();
  if (!trimmed || trimmed.length > 80) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (digits && digits === customerPhone.replace(/\D/g, "")) return null;
  return trimmed;
}

/**
 * Find the thread for an address, or create it, one caller at a time.
 *
 * "Look, then insert" let two webhooks for the same customer in the same
 * second both find nothing and both insert — she wrote "السلام عليكم" and her
 * question together, and the team answered her in two threads. The database
 * function holds a lock on the number for the duration, so the second caller
 * waits and finds the first one's row.
 *
 * Returns null only when that function does not exist yet (before its
 * migration), so the caller can fall back to the old path.
 */
async function findOrCreateLocked(input: {
  address: string;
  name: string | null;
  startedAt?: string;
  metadata?: Record<string, unknown>;
}): Promise<{ id: string; is_new: boolean } | null> {
  const { data, error } = await getAdminSupabaseClient().rpc("find_or_create_conversation", {
    p_restaurant_id: KIARA_RESTAURANT_ID,
    p_customer_phone: input.address,
    p_customer_name: input.name,
    p_started_at: input.startedAt ?? null,
    p_metadata: input.metadata ?? null,
  });
  if (error) {
    if (/find_or_create_conversation|could not find the function/i.test(error.message)) return null;
    throw new Error(`Conversation lookup failed: ${error.message}`);
  }
  const row = (Array.isArray(data) ? data[0] : data) as { id?: string; is_new?: boolean } | null;
  if (!row?.id) throw new Error("Conversation lookup returned no row");
  return { id: row.id, is_new: Boolean(row.is_new) };
}

export async function findOrCreateConversation(
  customerPhone: string,
  /** The sender's WhatsApp display name, when the engine forwarded one. */
  customerName?: string | null,
  startedAt?: string,
): Promise<{ id: string; is_new: boolean }> {
  const canonical = canonicalPhone(customerPhone);
  if (!canonical) throw new Error("Invalid customer phone");
  const admin = getAdminSupabaseClient();
  const name = usableCustomerName(customerName, canonical);

  const locked = await findOrCreateLocked({ address: canonical, name, startedAt });
  if (locked) {
    if (!locked.is_new && name) {
      // Fill the name in once; never overwrite one that's already there.
      await admin
        .from("conversations")
        .update({ customer_name: name })
        .eq("id", locked.id)
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .is("customer_name", null);
    }
    return locked;
  }

  // Before the find_or_create_conversation migration: the old path, except
  // that a failed lookup now stops here. Treating it as "no thread yet" is how
  // one number collected eleven threads in six minutes on 2026-10-04.
  const { data: existing, error: lookupError } = await admin
    .from("conversations")
    .select("id, customer_name")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("customer_phone", canonical)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lookupError) throw new Error(`Conversation lookup failed: ${lookupError.message}`);

  if (existing?.id) {
    // Fill the name in once; never overwrite one that's already there (it may
    // have been corrected by hand, and WhatsApp names change on a whim).
    if (name && !existing.customer_name) {
      await admin
        .from("conversations")
        .update({ customer_name: name })
        .eq("id", existing.id)
        .eq("restaurant_id", KIARA_RESTAURANT_ID);
    }
    return { id: existing.id as string, is_new: false };
  }

  const now = startedAt ?? new Date().toISOString();
  const { data: created, error } = await admin
    .from("conversations")
    .insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      customer_phone: canonical,
      customer_name: name,
      status: "active",
      started_at: now,
      last_message_at: now,
      last_inbound_at: null,
    })
    .select("id")
    .single();

  if (error || !created) {
    throw new Error(`Failed to create conversation: ${error?.message}`);
  }
  return { id: created.id as string, is_new: true };
}

/**
 * A WhatsApp group, as one thread.
 *
 * Groups ride the same row as a 1:1 chat: the group's jid goes in
 * `customer_phone` (it is the address the engine sends to, exactly as a phone
 * is) and the subject in `customer_name`. That keeps every existing path —
 * lookup, reply, media — working unchanged, and `metadata.chat_kind` is the
 * one bit that tells the inbox to file it under the groups tab instead of the
 * customer queue.
 */
export async function findOrCreateGroupConversation(
  chatJid: string,
  subject?: string | null,
  startedAt?: string,
): Promise<{ id: string; is_new: boolean }> {
  const admin = getAdminSupabaseClient();
  const name = (subject ?? "").trim().slice(0, 80) || null;

  const locked = await findOrCreateLocked({
    address: chatJid,
    name,
    startedAt,
    metadata: { chat_kind: "group" },
  });
  if (locked?.is_new) return locked;

  const { data: existing, error: lookupError } = await admin
    .from("conversations")
    .select("id, customer_name, metadata")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("customer_phone", chatJid)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lookupError) throw new Error(`Group lookup failed: ${lookupError.message}`);

  if (existing?.id) {
    // Unlike a person's pushName, a group's subject is the group's real title
    // and renaming one is deliberate — so this one does follow changes.
    const metadata = (existing.metadata as Record<string, unknown>) ?? {};
    const patch: Record<string, unknown> = {};
    if (name && name !== existing.customer_name) patch.customer_name = name;
    if (metadata.chat_kind !== "group") {
      patch.metadata = { ...metadata, chat_kind: "group" };
    }
    if (Object.keys(patch).length) {
      await admin
        .from("conversations")
        .update(patch)
        .eq("id", existing.id)
        .eq("restaurant_id", KIARA_RESTAURANT_ID);
    }
    return { id: existing.id as string, is_new: false };
  }

  const now = startedAt ?? new Date().toISOString();
  const { data: created, error } = await admin
    .from("conversations")
    .insert({
      restaurant_id: KIARA_RESTAURANT_ID,
      customer_phone: chatJid,
      customer_name: name,
      status: "active",
      started_at: now,
      last_message_at: now,
      last_inbound_at: null,
      metadata: { chat_kind: "group" },
    })
    .select("id")
    .single();

  if (error || !created) {
    throw new Error(`Failed to create group conversation: ${error?.message}`);
  }
  return { id: created.id as string, is_new: true };
}

/**
 * WhatsApp increasingly addresses 1:1 chats by an anonymized `@lid` instead of
 * the phone jid, and a reply typed in the phone app often carries nothing else
 * — no phone number anywhere on the message. So the first time a chat's lid
 * arrives alongside a resolvable phone, pin it to the conversation; lid-only
 * messages are then matched back through it instead of being dropped.
 */
export async function rememberChatLid(
  conversationId: string,
  chatLid: string
): Promise<void> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .maybeSingle();
  const metadata = (data?.metadata as Record<string, unknown>) ?? {};
  if (metadata.wa_lid === chatLid) return;
  await admin
    .from("conversations")
    .update({ metadata: { ...metadata, wa_lid: chatLid } })
    .eq("id", conversationId);
}

/**
 * The conversation for a phone, without creating one. Presence arrives for
 * chats that may never have written to us — a typing indicator is no reason to
 * conjure an empty thread.
 */
export async function findConversationByPhone(
  customerPhone: string
): Promise<{ id: string } | null> {
  const canonical = canonicalPhone(customerPhone);
  if (!canonical) return null;
  const { data } = await getAdminSupabaseClient()
    .from("conversations")
    .select("id")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("customer_phone", canonical)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.id ? { id: data.id as string } : null;
}

/** The conversation a lid-only message belongs to, if we've seen the lid. */
export async function findConversationByLid(
  chatLid: string
): Promise<{ id: string } | null> {
  const { data } = await getAdminSupabaseClient()
    .from("conversations")
    .select("id")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("metadata->>wa_lid", chatLid)
    .order("last_message_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.id ? { id: data.id as string } : null;
}

/** Idempotency check — the WhatsApp message id lives in external_message_sid. */
export async function hasMessageWithSid(sid: string): Promise<boolean> {
  const { data } = await getAdminSupabaseClient()
    .from("messages")
    .select("id")
    .eq("external_message_sid", sid)
    .maybeSingle();
  return Boolean(data?.id);
}

export async function saveMessage(params: {
  conversationId: string;
  role: "customer" | "agent" | "system";
  content: string;
  messageType: string;
  externalMessageSid: string;
  metadata?: Record<string, unknown>;
  deliveryStatus?: string;
  /** Original WhatsApp send time — keeps history-backfilled messages in order. */
  createdAt?: string;
  /**
   * Twilio's `SM`/`MM` sid. Written alongside `external_message_sid` (which
   * holds the same value) so dedupe and ack lookup keep working untouched
   * while the Twilio column the platform migration brought over becomes true.
   */
  twilioMessageSid?: string | null;
  /** The business number it went through or arrived on (`whatsapp_senders.id`, or `openwa`). */
  senderAccount?: string | null;
}): Promise<string | null> {
  const { data, error } = await getAdminSupabaseClient()
    .from("messages")
    .insert({
      conversation_id: params.conversationId,
      role: params.role,
      content: params.content,
      message_type: params.messageType,
      metadata: params.metadata ?? {},
      external_message_sid: params.externalMessageSid,
      channel: "whatsapp",
      delivery_status: params.deliveryStatus ?? "received",
      ...(params.twilioMessageSid ? { twilio_message_sid: params.twilioMessageSid } : {}),
      ...(params.createdAt ? { created_at: params.createdAt } : {}),
      ...(params.senderAccount ? { sender_account: params.senderAccount } : {}),
    })
    .select("id")
    .single();
  if (error) {
    // Unique-violation on external_message_sid => a concurrent dupe; treat as no-op.
    if (error.code === "23505") return null;
    throw new Error(`saveMessage failed: ${error.message}`);
  }
  return (data?.id as string) ?? null;
}

/**
 * Did a person on the team answer after this moment? Bot, welcome and order
 * notices are not answers, and neither is a reply that never went out. A failed
 * lookup says no: an extra alert is better than a customer nobody sees.
 */
export async function repliedByTeamSince(
  conversationId: string,
  since: string
): Promise<boolean> {
  const { data, error } = await getAdminSupabaseClient()
    .from("messages")
    .select("id")
    .eq("conversation_id", conversationId)
    .eq("role", "agent")
    .gt("created_at", since)
    .or("sender_team_member_id.not.is.null,metadata->>source.in.(app,whatsapp_app)")
    .not("delivery_status", "in", "(failed,undelivered)")
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[conversations] reply lookup failed", error.message);
    return false;
  }
  return Boolean(data);
}

/** Bump activity after a message lands. Increments unread for inbound. */
export async function bumpConversationActivity(
  conversationId: string,
  opts: { inbound: boolean; occurredAt?: string; incrementUnread?: boolean }
): Promise<void> {
  const admin = getAdminSupabaseClient();
  const now = opts.occurredAt ?? new Date().toISOString();
  const { data, error } = await admin
    .from("conversations")
    .select("last_message_at, last_inbound_at, unread_count")
    .eq("id", conversationId)
    .maybeSingle();
  if (error) throw new Error(`Unable to read conversation activity: ${error.message}`);
  const patch: Record<string, unknown> = {};
  if (!data?.last_message_at || Date.parse(now) > Date.parse(data.last_message_at)) patch.last_message_at = now;
  if (opts.inbound) {
    if (!data?.last_inbound_at || Date.parse(now) > Date.parse(data.last_inbound_at)) patch.last_inbound_at = now;
    if (opts.incrementUnread !== false) {
      patch.unread_count = ((data?.unread_count as number) ?? 0) + 1;
    }
  }
  if (!Object.keys(patch).length) return;
  const { error: updateError } = await admin.from("conversations").update(patch).eq("id", conversationId);
  if (updateError) throw new Error(`Unable to update conversation activity: ${updateError.message}`);
}

/**
 * Flag a conversation as handled directly in the WhatsApp app (a fromMe message
 * our app did not send). Stored in metadata so no schema change is needed; the
 * inbox card shows the green "handled on WhatsApp" state from this flag.
 */
export async function markHandledOnWhatsApp(
  conversationId: string
): Promise<void> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .maybeSingle();
  const metadata = {
    ...((data?.metadata as Record<string, unknown>) ?? {}),
    handled_on_whatsapp: true,
    handled_on_whatsapp_at: new Date().toISOString(),
  };
  await admin.from("conversations").update({ metadata }).eq("id", conversationId);
}

/**
 * Record which transport (and which Kiara number) a conversation is running on.
 *
 * Set from whichever number the customer last wrote to, so a reply always goes
 * back out the way her message came in. A customer who has history on the old
 * number and then messages the new one keeps her single thread — only the
 * number answering it changes.
 */
export async function rememberConversationTransport(
  conversationId: string,
  transport: "openwa" | "twilio" | "meta",
  waNumber?: string | null,
): Promise<void> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("conversations")
    .select("metadata")
    .eq("id", conversationId)
    .maybeSingle();
  const metadata = (data?.metadata as Record<string, unknown> | null) ?? {};
  if (metadata.transport === transport && (!waNumber || metadata.wa_number === waNumber)) {
    return;
  }
  await admin
    .from("conversations")
    .update({
      metadata: {
        ...metadata,
        transport,
        ...(waNumber ? { wa_number: waNumber } : {}),
      },
    })
    .eq("id", conversationId)
    .eq("restaurant_id", KIARA_RESTAURANT_ID);
}

/**
 * Records a provider's delivery report, never moving a mark backwards (see
 * lib/delivery-status). Returns how many rows changed: 0 when the report is
 * stale, or when no message carries this provider id yet.
 */
export async function updateDeliveryStatus(
  externalMessageSid: string,
  status: string,
  /** Twilio's own wording, kept verbatim next to our normalised value. */
  rawProviderStatus?: string | null
): Promise<number> {
  const replaceable = statusesReplaceableBy(status);
  let query = getAdminSupabaseClient()
    .from("messages")
    .update({
      delivery_status: status,
      ...(rawProviderStatus ? { twilio_status: rawProviderStatus } : {}),
    })
    .eq("external_message_sid", externalMessageSid);
  if (replaceable) {
    query = query.or(
      `delivery_status.is.null,delivery_status.in.(${replaceable.join(",")})`,
    );
  }
  const { data } = await query.select("id");
  return data?.length ?? 0;
}
