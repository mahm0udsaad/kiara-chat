import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BookingSheet } from "@/components/inbox/booking-sheet";
import { CallControl } from "@/components/inbox/call-control";
import { Composer, type ReplyTarget } from "@/components/inbox/composer";
import { MessageResendSheet } from "@/components/inbox/message-resend-sheet";
import { OutboxBubble } from "@/components/inbox/outbox-bubble";
import { ReplyQuote } from "@/components/inbox/reply-quote";
import { ConversationActionsButton } from "@/components/conversation-actions-button";
import {
  MEDIA_MESSAGE_TYPES,
  MediaAttachment,
} from "@/components/inbox/media-attachment";
import { PrimaryButton } from "@/components/primary-button";
import { TypingIndicator } from "@/components/typing-indicator";
import { ErrorState, InlineAlert, LoadingScreen } from "@/components/screen-state";
import { Badge } from "@/components/ui/badge";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { hitSize, radius, rtlText, spacing, type } from "@/constants/theme";
import { copyText } from "@/lib/clipboard";
import { useKeyboardPadding } from "@/lib/keyboard";
import {
  findSharedLocation,
  findSharedLocations,
  locationFromMessage,
  PIN_TYPES,
} from "@/lib/location";
import {
  bookingStageLabel,
  contactOutcomeLabel,
  contactOutcomeTone,
  closedWithOutcome,
  csStatusLabel,
  csStatusTone,
  formatPhone,
  formatters,
  relativeDayLabel,
} from "@/lib/format";
import {
  useBootstrap,
  useConversation,
  useConversationMessages,
  useDeleteMessage,
  useDismissBookingRequest,
  useMarkConversationRead,
  useSenders,
  useTakeConversation,
  useTakeOverConversation,
  useUpdateConversationActions,
} from "@/lib/queries";
import type { ReplyTo } from "@/lib/reply-quote";
import { tapFeedback } from "@/lib/haptics";
import { useTheme } from "@/providers/theme-provider";
import { useIsTyping } from "@/providers/inbox-live-provider";
import type { ConversationMessage } from "@/types/api";
import { markChatInteraction, useChatScreenPresence } from "@/lib/employee-presence";
import { useOutbox } from "@/lib/outbox";
import type { OutboxEntry } from "@/lib/outbox-core";

/** A message, or the date chip that introduces the messages below it. */
type ChatItem =
  | { kind: "message"; message: ConversationMessage }
  | { kind: "outbox"; entry: OutboxEntry }
  | { kind: "day"; id: string; label: string };

/**
 * Builds the render list newest-first (the list is inverted) and injects a day
 * separator whenever the calendar date changes.
 */
function buildChatItems(messages: ConversationMessage[]): ChatItem[] {
  const items: ChatItem[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    items.push({ kind: "message", message });

    const previous = messages[index - 1];
    const isDayBoundary =
      !previous ||
      new Date(previous.created_at).toDateString() !==
        new Date(message.created_at).toDateString();
    if (isDayBoundary) {
      items.push({
        kind: "day",
        id: `day-${message.id}`,
        label: relativeDayLabel(message.created_at),
      });
    }
  }
  return items;
}

function DaySeparator({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ alignItems: "center", paddingVertical: spacing.sm }}>
      <View
        style={{
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.xs,
          borderRadius: radius.full,
          backgroundColor: colors.surfaceSunken,
        }}
      >
        <Text style={{ ...type.caption, color: colors.textSecondary, ...rtlText }}>{label}</Text>
      </View>
    </View>
  );
}

/**
 * What an empty message actually was.
 *
 * Everything with no text used to read "رسالة وسائط", so a customer's emoji
 * reaction looked like a photo or voice note that had failed to load — staff
 * reported it as lost media. Older rows stored before the webhook wrote a
 * reaction's emoji into the message still arrive empty, hence the labels.
 */
function emptyMessageLabel(messageType: string): string {
  switch (messageType) {
    case "reaction":
      return "تفاعلت العميلة على رسالة";
    case "contacts":
      return "جهة اتصال مُرسلة";
    case "unsupported":
      return "⚠️ رسالة غير مدعومة من واتساب — اطلبي من العميلة إعادة إرسالها";
    default:
      return MEDIA_MESSAGE_TYPES.has(messageType) ? "رسالة وسائط" : "رسالة بدون نص";
  }
}

function MessageDeliveryIndicator({ status }: { status: string | null | undefined }) {
  const { colors } = useTheme();
  const isFailed = status === "failed" || status === "undelivered";
  const label = isFailed
    ? status === "undelivered" ? "لم يتم التسليم" : "لم يتم الإرسال"
    : status === "queued"
      ? "بانتظار الإرسال"
      : status === "pending" || status === "sending"
        ? "جارٍ الإرسال"
        : null;

  if (!label) return null;

  return (
    <View
      accessibilityRole="text"
      accessibilityLabel={label}
      style={{
        alignSelf: "flex-start",
        flexDirection: "row-reverse",
        alignItems: "center",
        gap: spacing.xs,
        paddingHorizontal: spacing.sm,
        paddingVertical: 2,
        borderRadius: radius.full,
        backgroundColor: isFailed ? colors.dangerSoft : colors.surfaceSunken,
      }}
    >
      <IconSymbol
        name={isFailed ? "exclamationmark.circle" : "clock"}
        color={isFailed ? colors.onDangerSoft : colors.textSecondary}
        size={13}
      />
      <Text
        style={{
          ...type.caption,
          color: isFailed ? colors.onDangerSoft : colors.textSecondary,
          ...rtlText,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

/** WhatsApp's light blue, readable on the brand bubble an outbound message sits in. */
const READ_TICK = "#7DD3FC";

/**
 * WhatsApp's own marks: one tick once sent, two once it reached her phone, and
 * two in blue once she read it. Anything earlier or failed is the pill's job
 * (MessageDeliveryIndicator), so this draws nothing for those.
 */
function DeliveryTicks({ status, color }: { status: string | null | undefined; color: string }) {
  if (status !== "sent" && status !== "delivered" && status !== "read") return null;
  const label =
    status === "read" ? "قُرئت" : status === "delivered" ? "تم التسليم" : "تم الإرسال";
  const tint = status === "read" ? READ_TICK : color;
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={label}
      style={{ flexDirection: "row", alignItems: "center", opacity: status === "read" ? 1 : 0.75 }}
    >
      <IconSymbol name="checkmark" color={tint} size={12} />
      {status !== "sent" ? (
        <View style={{ marginStart: -7 }}>
          <IconSymbol name="checkmark" color={tint} size={12} />
        </View>
      ) : null}
    </View>
  );
}

function replyToOf(message: ConversationMessage): ReplyTo | null {
  const value = message.metadata?.reply_to;
  return value && typeof value === "object" ? (value as ReplyTo) : null;
}

const MessageBubble = memo(function MessageBubble({
  message,
  onResend,
  viaLabel = null,
}: {
  message: ConversationMessage;
  onResend: (body: string) => void;
  /** Which business number, when it is not the usual one ("عبر +966…"). */
  viaLabel?: string | null;
}) {
  const { colors } = useTheme();

  // System notes are the app talking about the conversation, not a party in it,
  // so they get a centred neutral chip rather than a speech bubble.
  if (message.role === "system") {
    return (
      <View style={{ alignItems: "center", paddingVertical: spacing.xs }}>
        <View
          style={{
            maxWidth: "88%",
            flexDirection: "row-reverse",
            alignItems: "center",
            gap: spacing.xs + 2,
            paddingHorizontal: spacing.md,
            paddingVertical: spacing.sm,
            borderRadius: radius.md,
            backgroundColor: colors.surfaceSunken,
          }}
        >
          <IconSymbol name="info.circle" color={colors.textTertiary} size={14} />
          <Text
            selectable
            style={{ flex: 1, ...type.footnote, color: colors.textSecondary, ...rtlText }}
          >
            {message.content || "تحديث النظام"}
          </Text>
        </View>
      </View>
    );
  }

  const outbound = message.role === "agent";
  const sharedLocation = locationFromMessage(message);
  // A pasted link becomes a map card only when the link is the message. A
  // longer text that merely carries one (a step reminder with the client's
  // pin) stays text: the card shows two lines and hid which step it was.
  const rendersAsLocation =
    PIN_TYPES.has(message.message_type) ||
    Boolean(
      sharedLocation?.url &&
        sharedLocation.source !== "text" &&
        (sharedLocation.source !== "link" || isShortLinkLabel(sharedLocation.label)),
    );
  const slots = MEDIA_MESSAGE_TYPES.has(message.message_type)
    ? (message.metadata?.media ?? [])
    : [];
  // A media message with no caption and nothing renderable still needs to say
  // *something*, otherwise the bubble is an empty box.
  const placeholder = slots.length === 0 && !message.content;
  // Sent with a link: show the button she got, not the address.
  const sentLink = message.metadata?.link as { label: string; url: string } | undefined;
  const link = sentLink?.url && message.content?.endsWith(sentLink.url) ? sentLink : null;
  // In a group, "who said this" is the whole point — the ingest webhook stamps
  // it on the message because the thread itself is the group, not a person.
  const speaker =
    !outbound && typeof message.metadata?.participant_name === "string"
      ? message.metadata.participant_name.trim()
      : "";

  const replyTo = replyToOf(message);
  const quote = replyTo ? <ReplyQuote replyTo={replyTo} outbound={outbound} /> : null;

  if (rendersAsLocation) {
    const label = sharedLocation?.label || "موقع مُرسل";
    const url = sharedLocation?.url ?? null;
    return (
      <View
        style={{
          maxWidth: "84%",
          alignSelf: outbound ? "flex-start" : "flex-end",
          padding: spacing.sm,
          gap: spacing.sm,
          borderRadius: radius.lg + 2,
          borderCurve: "continuous",
          backgroundColor: outbound ? colors.brand : colors.surface,
          borderWidth: outbound ? 0 : 1,
          borderColor: colors.border,
        }}
      >
        {speaker ? (
          <Text numberOfLines={1} style={{ ...type.caption, color: colors.brand, ...rtlText }}>
            {speaker}
          </Text>
        ) : null}
        {quote}
        <Pressable
          accessibilityRole={url ? "link" : "text"}
          accessibilityLabel={
            url ? `${label}، فتح الموقع على الخريطة` : `${label}، تعذّر قراءة الإحداثيات`
          }
          disabled={!url}
          onPress={() => {
            if (!url) return;
            tapFeedback();
            void Linking.openURL(url).catch(() => {});
          }}
          style={({ pressed }) => ({
            minWidth: 210,
            flexDirection: "row-reverse",
            alignItems: "center",
            gap: spacing.md,
            padding: spacing.md,
            borderRadius: radius.md,
            backgroundColor: outbound ? "rgba(255,255,255,0.14)" : colors.brandSoft,
            opacity: pressed ? 0.72 : 1,
          })}
        >
          <View
            style={{
              width: 42,
              height: 42,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: radius.full,
              backgroundColor: outbound ? "rgba(255,255,255,0.18)" : colors.surface,
            }}
          >
            <IconSymbol
              name="mappin.and.ellipse"
              color={outbound ? colors.onBrand : colors.brand}
              size={23}
            />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              numberOfLines={2}
              style={{
                ...type.calloutStrong,
                color: outbound ? colors.onBrand : colors.text,
                ...rtlText,
              }}
            >
              {label}
            </Text>
            <Text
              style={{
                ...type.caption,
                color: outbound ? colors.onBrand : url ? colors.brand : colors.textTertiary,
                ...rtlText,
              }}
            >
              {url ? "فتح على الخريطة" : "تعذّر قراءة إحداثيات الموقع"}
            </Text>
          </View>
          {url ? (
            <IconSymbol
              name="chevron.left"
              color={outbound ? colors.onBrand : colors.brand}
              size={18}
            />
          ) : null}
        </Pressable>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
          <Text
            style={{
              ...type.caption,
              fontWeight: "400",
              opacity: 0.75,
              color: outbound ? colors.onBrand : colors.textTertiary,
              fontVariant: ["tabular-nums"],
              textAlign: "left",
            }}
          >
            {formatters.time.format(new Date(message.created_at))}
          </Text>
          {outbound ? (
            <DeliveryTicks status={message.delivery_status} color={colors.onBrand} />
          ) : null}
        </View>
        {outbound ? <MessageDeliveryIndicator status={message.delivery_status} /> : null}
      </View>
    );
  }

  return (
    <View
      style={{
        maxWidth: slots.length ? "88%" : "84%",
        alignSelf: outbound ? "flex-start" : "flex-end",
        paddingHorizontal: spacing.md + 2,
        paddingVertical: spacing.sm + 2,
        gap: spacing.xs,
        borderRadius: radius.lg + 2,
        borderCurve: "continuous",
        // Tail corner: the bubble squares off on the side it is anchored to.
        borderBottomStartRadius: outbound ? radius.sm - 2 : radius.lg + 2,
        borderBottomEndRadius: outbound ? radius.lg + 2 : radius.sm - 2,
        backgroundColor: outbound ? colors.brand : colors.surface,
        borderWidth: outbound ? 0 : 1,
        borderColor: colors.border,
      }}
    >
      {speaker ? (
        <Text
          numberOfLines={1}
          style={{ ...type.caption, color: colors.brand, ...rtlText }}
        >
          {speaker}
        </Text>
      ) : null}

      {quote}

      {slots.map((slot, index) => (
        <MediaAttachment
          key={slot.storage_path ?? `${message.id}-${index}`}
          slot={slot}
          messageType={message.message_type}
          outbound={outbound}
        />
      ))}

      {placeholder ? (
        <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.xs + 2 }}>
          <IconSymbol
            name="paperplane.fill"
            color={outbound ? colors.onBrand : colors.textTertiary}
            size={14}
          />
          <Text
            selectable
            style={{
              flexShrink: 1,
              ...type.body,
              color: outbound ? colors.onBrand : colors.text,
              fontStyle: "italic",
              ...rtlText,
            }}
          >
            {emptyMessageLabel(message.message_type)}
          </Text>
        </View>
      ) : message.content ? (
        // A direct child of the bubble, so it gets the bubble's full width,
        // and Android's "simple" line breaking. Inside a row, with the default
        // "highQuality" breaking, Android measured the text a little narrower
        // than it drew it, wrapped the last word onto a line the bubble had no
        // height for, and cut it: «حق الاظافر» showed as «حق», «بكم المساج
        // لبئرعسكر» as «بكم المساج».
        <Text
          selectable
          textBreakStrategy="simple"
          style={{
            ...type.body,
            color: outbound ? colors.onBrand : colors.text,
            ...rtlText,
          }}
        >
          {linkedText(
            link ? message.content.slice(0, -link.url.length).trimEnd() : message.content,
            outbound ? colors.onBrand : colors.brand,
          )}
        </Text>
      ) : null}
      {link ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={link.label}
          onPress={() => void Linking.openURL(link.url)}
          style={({ pressed }) => ({
            minHeight: hitSize.min,
            alignItems: "center",
            justifyContent: "center",
            marginTop: spacing.xs,
            borderRadius: radius.md,
            backgroundColor: "rgba(255,255,255,0.16)",
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text style={{ ...type.calloutStrong, color: outbound ? colors.onBrand : colors.brand }}>
            {link.label}
          </Text>
        </Pressable>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
          <Text style={{ ...type.caption, fontWeight: "400", opacity: 0.75, color: outbound ? colors.onBrand : colors.textTertiary, fontVariant: ["tabular-nums"], textAlign: "left" }}>
            {formatters.time.format(new Date(message.created_at))}
            {viaLabel ? ` · ${viaLabel}` : ""}
          </Text>
          {outbound ? (
            <DeliveryTicks status={message.delivery_status} color={colors.onBrand} />
          ) : null}
        </View>
        {message.content && message.message_type !== "reaction" ? (
          <Pressable accessibilityRole="button" accessibilityLabel="إعادة إرسال الرسالة" onPress={() => onResend(message.content)} hitSlop={spacing.sm} style={({ pressed }) => ({ minWidth: hitSize.min, minHeight: hitSize.min - 12, flexDirection: "row-reverse", alignItems: "center", justifyContent: "center", gap: 3, opacity: pressed ? 0.55 : 0.78 })}>
            <IconSymbol name="paperplane.fill" color={outbound ? colors.onBrand : colors.textSecondary} size={12} />
            <Text style={{ ...type.caption, color: outbound ? colors.onBrand : colors.textSecondary, ...rtlText }}>إعادة</Text>
          </Pressable>
        ) : null}
      </View>
      {outbound ? <MessageDeliveryIndicator status={message.delivery_status} /> : null}
    </View>
  );
});

const keyOfChatItem = (item: ChatItem) =>
  item.kind === "day"
    ? item.id
    : item.kind === "outbox"
      ? `outbox-${item.entry.key}`
      : item.message.id;

/** A link's own text short enough that the message is the location itself. */
function isShortLinkLabel(label: string | null): boolean {
  return !label || (label.length <= 80 && !label.includes("\n"));
}

const URL_IN_TEXT = /(https?:\/\/[^\s]+)/g;

/** The text with its links tappable; everything else unchanged. */
function linkedText(content: string, linkColor: string) {
  const parts = content.split(URL_IN_TEXT);
  if (parts.length === 1) return content;
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <Text
        key={index}
        accessibilityRole="link"
        onPress={() => {
          tapFeedback();
          void Linking.openURL(part).catch(() => {});
        }}
        style={{ color: linkColor, textDecorationLine: "underline" }}
      >
        {part}
      </Text>
    ) : (
      part
    ),
  );
}

export default function ConversationScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardPadding();
  // Time on this screen, while she is touching or typing, is the report's
  // "time in chats".
  useChatScreenPresence();
  const router = useRouter();
  const params = useLocalSearchParams<{
    id: string | string[];
    draft?: string | string[];
  }>();
  const id = useMemo(
    () => (Array.isArray(params.id) ? (params.id[0] ?? "") : (params.id ?? "")),
    [params.id],
  );
  const forwardedDraft = Array.isArray(params.draft)
    ? (params.draft[0] ?? "")
    : (params.draft ?? "");

  // One conversation, one subscription — the thread only cares about its own.
  const typing = useIsTyping(id);

  const conversation = useConversation(id);
  const messageHistory = useConversationMessages(id);
  // Messages on a second business number say so; the usual number and the
  // orders number say nothing, so ordinary threads look as they always did.
  const senderList = useSenders().data?.senders;
  const viaLabelFor = useCallback(
    (message: ConversationMessage): string | null => {
      const account = message.metadata?.sender_account;
      if (typeof account !== "string" || account === "meta" || account === "openwa") return null;
      const sender = senderList?.find((item) => item.id === account);
      return sender?.phone ? `عبر \u2066${formatPhone(sender.phone)}\u2069` : "عبر رقم آخر";
    },
    [senderList],
  );
  const bootstrap = useBootstrap();
  const { mutate: markRead } = useMarkConversationRead(id);
  const take = useTakeConversation(id);
  const takeover = useTakeOverConversation(id);
  const conversationActions = useUpdateConversationActions(id);
  const dismissBooking = useDismissBookingRequest(id);
  const [takeoverReason, setTakeoverReason] = useState("");
  const [bookingOpen, setBookingOpen] = useState(false);
  const [resendBody, setResendBody] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const deleteMessage = useDeleteMessage(id);
  // Hides it from Kiara's own view only — there is no "delete for everyone"
  // on the Business Platform, so this can never reach the customer's phone.
  const confirmDeleteMessage = (messageId: string) => {
    tapFeedback();
    Alert.alert("حذف الرسالة؟", "ستُخفى من هذه المحادثة في كيارا فقط، ولن يتغيّر شيء في واتساب العميلة.", [
      { text: "إلغاء", style: "cancel" },
      {
        text: "حذف",
        style: "destructive",
        onPress: () =>
          deleteMessage.mutate(messageId, {
            onError: (err) =>
              Alert.alert("تعذّر الحذف", err instanceof Error ? err.message : "حدث خطأ غير متوقع"),
          }),
      },
    ]);
  };

  const copyMessage = (content: string) => {
    tapFeedback();
    void copyText(content).catch(() => {});
  };

  // The long-press menu itself — copy only offered when there's actual text
  // to copy (a media-only message has nothing worth putting on the clipboard).
  const showMessageActions = (message: ConversationMessage) => {
    tapFeedback();
    const options: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] =
      [];
    if (message.role !== "system") {
      options.push({
        text: "رد على الرسالة",
        onPress: () => {
          setReplyTarget({ id: message.id, role: message.role, content: message.content, messageType: message.message_type });
        },
      });
    }
    if (message.content) {
      options.push({ text: "نسخ الرسالة", onPress: () => copyMessage(message.content) });
    }
    options.push({ text: "حذف الرسالة", style: "destructive", onPress: () => confirmDeleteMessage(message.id) });
    options.push({ text: "إلغاء", style: "cancel" });
    Alert.alert("خيارات الرسالة", undefined, options);
  };

  const messages = useMemo(() => {
    const pages = messageHistory.data?.pages;
    if (!pages?.length) return conversation.data?.messages;
    const seen = new Set<string>();
    return [
      ...[...pages].reverse().flatMap((page) => page.messages),
      ...(conversation.data?.messages ?? []),
    ]
      .filter((message) => {
        if (seen.has(message.id)) return false;
        seen.add(message.id);
        return true;
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [conversation.data?.messages, messageHistory.data?.pages]);
  const currentConversation = conversation.data?.conversation;
  const myTeamMemberId = bootstrap.data?.session.teamMemberId ?? null;
  const canMarkRead = Boolean(
    currentConversation?.isGroup ||
      (myTeamMemberId && currentConversation?.assigned_to === myTeamMemberId),
  );
  // Her replies the thread does not have yet (sending, or failed with a
  // retry) sit below everything else, newest at the bottom.
  const threadMessageIds = useMemo(
    () => new Set((messages ?? []).map((message) => message.id)),
    [messages],
  );
  const outbox = useOutbox(id, threadMessageIds);
  const chatItems = useMemo<ChatItem[]>(
    () => [
      ...[...outbox].reverse().map((entry) => ({ kind: "outbox" as const, entry })),
      ...buildChatItems(messages ?? []),
    ],
    [messages, outbox],
  );
  // Read from the thread the same way the web inbox does, so a pin or a maps
  // link she already sent fills the booking sheet instead of being retyped.
  // The server sends the same value; this keeps working against older builds
  // of the API that do not.
  const sharedLocation = useMemo(
    () => conversation.data?.sharedLocation ?? findSharedLocation(messages ?? []),
    [conversation.data?.sharedLocation, messages],
  );
  const sharedLocations = useMemo(() => {
    const combined = [
      ...findSharedLocations(messages ?? []),
      ...(conversation.data?.sharedLocation ? [conversation.data.sharedLocation] : []),
    ].sort((left, right) => right.at.localeCompare(left.at));
    const seen = new Set<string>();
    return combined.filter((location) => {
      const key = (location.url || location.value).trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [conversation.data, messages]);

  useEffect(() => {
    if (canMarkRead && (currentConversation?.unread_count ?? 0) > 0) markRead();
  }, [canMarkRead, currentConversation?.unread_count, markRead]);

  if (conversation.isLoading) return <LoadingScreen label="جارٍ فتح المحادثة…" />;
  if (conversation.isError || !conversation.data) {
    return (
      <ErrorState
        title="تعذر فتح المحادثة"
        message={conversation.error?.message ?? "المحادثة غير موجودة"}
        onRetry={() => void conversation.refetch()}
      />
    );
  }

  const current = conversation.data.conversation;
  const isGroup = current.isGroup ?? false;
  // A group's `customer_phone` is its jid, so it is never a usable fallback.
  const headerName =
    current.customer_name || (isGroup ? "مجموعة" : current.customer_phone);
  const booking = current.bookingRequest ?? null;
  const isAssignedToMe = Boolean(
    bootstrap.data?.session.teamMemberId &&
      current.assigned_to === bootstrap.data.session.teamMemberId,
  );
  const isAdmin = bootstrap.data?.session.role === "admin";
  const canTakeConversations =
    bootstrap.data?.capabilities.canTakeConversations === true;
  const canUpdateConversation = isAdmin || isAssignedToMe;
  // Nobody replies into someone else's thread directly. Any active employee
  // can explicitly take it over with a reason; only then does the composer
  // appear, preserving one owner and one audit trail.
  //
  // A group is the exception: it belongs to the whole team, so every employee
  // writes in it directly and there is no claim step to pass through first.
  const canReply = isGroup || isAssignedToMe;
  // Replying is not the same as raising a ticket: the booking form needs a
  // customer phone, which a group does not have.
  const canBook = canReply && !isGroup;
  const assignedName =
    bootstrap.data?.agents.find((agent) => agent.id === current.assigned_to)
      ?.fullName ?? "موظفة أخرى";

  return (
    <KeyboardAvoidingView
      behavior={process.env.EXPO_OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={process.env.EXPO_OS === "ios" ? insets.top + 44 : 0}
      onLayout={keyboard.onLayout}
      onTouchStart={markChatInteraction}
      style={{
        flex: 1,
        backgroundColor: colors.background,
        // Android's edge-to-edge window never resizes for the keyboard, so the
        // thread is lifted here instead. See useKeyboardPadding.
        paddingBottom: keyboard.paddingBottom,
      }}
    >
      {/* The name in the header is the way into the customer's record: an
          employee mid-chat wants her history, not a trip through the calendar
          to find the same person. `title` stays set so the back button on the
          pushed screen still has a short label to fall back to. */}
      <Stack.Screen
        options={{
          title: headerName,
          headerTitle: () => (
            <Pressable
              accessibilityRole="button"
              disabled={isGroup}
              accessibilityLabel={
                isGroup ? headerName : `ملف ${headerName}`
              }
              accessibilityHint="يفتح سجل العميلة وحجوزاتها"
              onPress={() =>
                router.navigate({
                  pathname: "/customer/[phone]",
                  params: {
                    phone: current.customer_phone,
                    name: current.customer_name ?? "",
                  },
                })
              }
              style={({ pressed }) => ({
                alignItems: "center",
                gap: 1,
                paddingHorizontal: spacing.sm,
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Text
                numberOfLines={1}
                style={{ ...type.headline, color: colors.text, ...rtlText }}
              >
                {headerName}
              </Text>
              {/* A group is not a customer: there is no record behind it, and
                  its jid would open somebody else's timeline or none at all. */}
              {isGroup ? (
                <View
                  style={{
                    flexDirection: "row-reverse",
                    alignItems: "center",
                    gap: spacing.xs,
                  }}
                >
                  <IconSymbol name="person.2" size={11} color={colors.textTertiary} />
                  <Text style={{ ...type.caption, color: colors.textTertiary }}>
                    مجموعة واتساب
                  </Text>
                </View>
              ) : (
                <View
                  style={{
                    flexDirection: "row-reverse",
                    alignItems: "center",
                    gap: spacing.xs,
                  }}
                >
                  <IconSymbol name="person.crop.circle" size={11} color={colors.brand} />
                  <Text style={{ ...type.caption, color: colors.brand }}>
                    عرض الملف
                  </Text>
                </View>
              )}
            </Pressable>
          ),
        }}
      />

      {/* Pinned context strip — status must stay visible while scrolling back.
          Still one line, but now a scrolling one. It used to rely on the phone
          number shrinking to absorb overflow; once the call control joined the
          badges, the booking and actions buttons were pushed off the edge with
          no way to reach them. Scrolling keeps every control reachable without
          taking a second row from the conversation.

          `flexGrow: 1` keeps the common case byte-identical: when everything
          fits, the content fills the width and nothing scrolls at all. */}
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface,
        }}
      >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexDirection: "row-reverse",
          alignItems: "center",
          gap: spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.sm,
          flexGrow: 1,
        }}
      >
        {/* A group has no CS lifecycle: nobody claims it, the assistant never
            replies in it, and no one is waiting on it — so the status would
            read as stale on every group, forever.

            An unclaimed thread has no lifecycle yet either: "جاري المحادثة"
            over the استلام المحادثة button contradicts the button itself. */}
        {isGroup ? null : current.assigned_to ? (
          // The outcome badge below says how a closed chat ended.
          closedWithOutcome(current.csStatus, current.contactOutcome) ? null : (
            <Badge label={csStatusLabel[current.csStatus]} tone={csStatusTone[current.csStatus]} />
          )
        ) : (
          <Badge tone="warning" icon="person.crop.circle" label="غير مستلمة" />
        )}
        {current.bookingStage ? (
          <Badge label={bookingStageLabel[current.bookingStage]} tone="neutral" />
        ) : null}
        {current.contactOutcome ? (
          <Badge
            label={contactOutcomeLabel[current.contactOutcome]}
            tone={contactOutcomeTone[current.contactOutcome]}
          />
        ) : null}
        {/* In the strip rather than behind the actions menu: deciding to call
            is a mid-chat decision, and this is also the only place that says
            whether calling is possible at all — and, once one is up, the only
            place the call is visible. Not on a group — its `customer_phone` is
            a jid, and there is nobody to call.

            Kept at this end of the strip, with the number and حجز between it
            and the actions pencil: the two used to sit side by side, and staff
            reaching for the pencil to set the chat's status were hitting
            "طلب إذن الاتصال" instead — a message that goes to the customer. */}
        <CallControl conversationId={id} enabled={!isGroup} />
        <Text
          selectable
          numberOfLines={1}
          style={{
            // Was flexShrink: 1, back when truncating the number was how this
            // strip coped with running out of width. The strip scrolls now, so
            // the number stays whole.
            flexShrink: 0,
            ...type.caption,
            color: colors.textTertiary,
            fontVariant: ["tabular-nums"],
            // A phone number is an LTR run; without this the leading "+" is
            // reordered to the end and the digit groups read backwards.
            writingDirection: "ltr",
            textAlign: "left",
          }}
        >
          {isGroup ? "" : current.customer_phone}
        </Text>
        {/* Confirming an appointment is the most common thing an employee does
            mid-chat, so it sits in the pinned strip rather than behind the
            composer's attachment menu — reachable whether or not the assistant
            collected a booking first.

            Not on a group, though: a booking is raised against the customer's
            phone, and a group's `customer_phone` is its jid. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تأكيد الحجز وطلب السائق"
          accessibilityHint="يفتح نموذج حفظ الموعد"
          disabled={!canBook}
          onPress={() => setBookingOpen(true)}
          style={({ pressed }) => ({
            flexDirection: "row-reverse",
            alignItems: "center",
            gap: spacing.xs,
            minHeight: hitSize.min - 8,
            paddingHorizontal: spacing.sm + 2,
            borderRadius: radius.full,
            backgroundColor: pressed ? colors.brand : colors.brandSoft,
            opacity: canBook ? 1 : 0.45,
          })}
        >
          {({ pressed }) => (
            <>
              <IconSymbol
                name="calendar"
                size={14}
                color={pressed ? colors.onBrand : colors.onBrandSoft}
              />
              <Text
                style={{
                  ...type.caption,
                  color: pressed ? colors.onBrand : colors.onBrandSoft,
                  ...rtlText,
                }}
              >
                حجز
              </Text>
            </>
          )}
        </Pressable>
        <ConversationActionsButton
          conversationId={id}
          csStatus={current.csStatus}
          bookingStage={current.bookingStage}
          contactOutcome={current.contactOutcome ?? null}
          bookingReceipt={current.bookingReceipt ?? null}
          reminder={current.reminderConfirmation}
          labelIds={current.labelIds}
          labels={bootstrap.data?.labels ?? []}
          bookingStages={bootstrap.data?.bookingStages ?? []}
          agents={bootstrap.data?.agents ?? []}
          assignedTo={current.assigned_to}
          myTeamMemberId={bootstrap.data?.session.teamMemberId ?? null}
          isAdmin={Boolean(isAdmin)}
          section={current.section}
          routedTo={current.routedTo}
          canEdit={canUpdateConversation}
          pending={conversationActions.isPending}
          error={conversationActions.error?.message ?? null}
          onSave={(input, onSuccess) =>
            conversationActions.mutate(input, { onSuccess })
          }
        />
      </ScrollView>
      </View>

      {/* The assistant collected the details; a human still owns the date. The
          banner pins to the top of the thread, like the web inbox, so it is the
          first thing seen on opening the chat rather than something to scroll
          back for. */}
      {booking ? (
        <View
          style={{
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.md,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
            backgroundColor: colors.brandSoft,
          }}
        >
          <View
            style={{
              flexDirection: "row-reverse",
              alignItems: "center",
              gap: spacing.sm,
            }}
          >
            <IconSymbol name="calendar" color={colors.onBrandSoft} size={17} />
            <Text
              style={{
                flex: 1,
                ...type.subheadStrong,
                color: colors.onBrandSoft,
                ...rtlText,
              }}
            >
              جمع المساعد تفاصيل حجز
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="تجاهل طلب الحجز"
              disabled={!canReply || dismissBooking.isPending}
              onPress={() => dismissBooking.mutate()}
              hitSlop={spacing.sm}
              style={({ pressed }) => ({
                width: hitSize.min - 12,
                height: hitSize.min - 12,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: radius.full,
                opacity: !canReply || pressed || dismissBooking.isPending ? 0.5 : 1,
              })}
            >
              <IconSymbol name="xmark" color={colors.onBrandSoft} size={15} />
            </Pressable>
          </View>

          <Text
            selectable
            style={{ ...type.footnote, color: colors.onBrandSoft, ...rtlText }}
          >
            {[
              booking.service ? `الخدمة: ${booking.service}` : "",
              booking.time ? `الموعد: ${booking.time}` : "",
              booking.location ? `الموقع: ${booking.location}` : "",
            ]
              .filter(Boolean)
              .join(" · ") || booking.summary}
          </Text>

          <PrimaryButton
            label="تأكيد الحجز وطلب السائق"
            icon="checkmark.circle"
            disabled={!canReply}
            onPress={() => setBookingOpen(true)}
          />
          {dismissBooking.error ? (
            <InlineAlert message={dismissBooking.error.message} />
          ) : null}
        </View>
      ) : null}

      <BookingSheet
        open={bookingOpen}
        onClose={() => setBookingOpen(false)}
        conversationId={id}
        booking={booking}
        sharedLocation={sharedLocation}
        sharedLocations={sharedLocations}
      />

      {resendBody !== null ? (
        <MessageResendSheet
          open
          conversationId={id}
          originalBody={resendBody}
          onClose={() => setResendBody(null)}
        />
      ) : null}

      <FlatList
        // Inverted so new messages land at the bottom without manual scrolling.
        inverted
        // Bounded on purpose: React Native defaults `flexShrink` to 0, so
        // without this the list sizes to its full content height in this
        // column and a long thread pushes the action bar past the parent.
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        data={chatItems}
        keyExtractor={keyOfChatItem}
        renderItem={({ item }) =>
          item.kind === "day" ? (
            <DaySeparator label={item.label} />
          ) : item.kind === "outbox" ? (
            <OutboxBubble entry={item.entry} />
          ) : (
            <Pressable
              onLongPress={() => showMessageActions(item.message)}
              delayLongPress={400}
            >
              <MessageBubble
                message={item.message}
                onResend={setResendBody}
                viaLabel={viaLabelFor(item.message)}
              />
            </Pressable>
          )
        }
        // A long thread is the one list here that really can reach hundreds of
        // rows, so it gets the tightest window of any list in the app.
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={9}
        removeClippedSubviews={process.env.EXPO_OS === "android"}
        contentContainerStyle={{
          padding: spacing.lg,
          gap: spacing.sm + 2,
          flexGrow: 1,
          justifyContent: "flex-start",
        }}
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        onEndReachedThreshold={0.25}
        onEndReached={() => {
          if (messageHistory.hasNextPage && !messageHistory.isFetchingNextPage) {
            void messageHistory.fetchNextPage();
          }
        }}
        ListFooterComponent={
          messageHistory.isFetchingNextPage ? (
            <Text
              style={{
                paddingVertical: spacing.md,
                ...type.footnote,
                color: colors.textTertiary,
                ...rtlText,
                textAlign: "center",
              }}
            >
              جارٍ تحميل الرسائل الأقدم…
            </Text>
          ) : messageHistory.isFetchNextPageError ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void messageHistory.fetchNextPage()}
              style={{ paddingVertical: spacing.md }}
            >
              <Text
                style={{
                  ...type.footnote,
                  color: colors.danger,
                  ...rtlText,
                  textAlign: "center",
                }}
              >
                تعذّر تحميل الرسائل الأقدم — اضغطي للمحاولة
              </Text>
            </Pressable>
          ) : null
        }
      />

      {typing ? (
        <View
          style={{
            alignSelf: "flex-end",
            marginHorizontal: spacing.lg,
            marginBottom: spacing.sm,
            paddingHorizontal: spacing.md,
            paddingVertical: spacing.sm,
            borderRadius: radius.lg,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface,
          }}
        >
          <TypingIndicator label={false} />
        </View>
      ) : null}

      <View
        style={{
          gap: spacing.sm,
          paddingHorizontal: spacing.md,
          paddingTop: spacing.md,
          // The gesture bar is behind the keyboard while it is open, so its
          // inset would only add dead space under the composer.
          paddingBottom: spacing.md + (keyboard.keyboardVisible ? 0 : insets.bottom),
          borderTopWidth: 1,
          borderTopColor: colors.border,
          backgroundColor: colors.surface,
        }}
      >
        {!canReply ? (
          <>
            {take.error ? <InlineAlert message={take.error.message} /> : null}
            {takeover.error ? <InlineAlert message={takeover.error.message} /> : null}
            {!current.assigned_to ? (
              canTakeConversations ? (
                <PrimaryButton
                  testID="take-conversation"
                  label="استلام المحادثة"
                  loadingLabel="جارٍ استلام المحادثة…"
                  icon="checkmark.circle"
                  loading={take.isPending}
                  onPress={() => take.mutate()}
                />
              ) : (
                <InlineAlert
                  tone="warning"
                  message="هذا الحساب غير مرتبط بعضوية فريق نشطة، لذلك لا يمكنه استلام المحادثات. تواصلي مع الإدارة لتصحيح الحساب."
                />
              )
            ) : canTakeConversations ? (
              // Any active employee may rescue a colleague's conversation, but
              // not silently: the reason appears in the owner report.
              <View style={{ gap: spacing.sm }}>
                <InlineAlert
                  tone="warning"
                  message={`هذه المحادثة مستلمة من ${assignedName}. إذا كانت غير متاحة يمكنك استلام المحادثة بعد كتابة السبب.`}
                />
                <TextInput
                  accessibilityLabel="سبب استلام المحادثة من موظفة أخرى"
                  placeholder="سبب الاستلام…"
                  placeholderTextColor={colors.textTertiary}
                  value={takeoverReason}
                  onChangeText={setTakeoverReason}
                  style={{
                    minHeight: hitSize.comfortable,
                    paddingHorizontal: spacing.lg,
                    paddingVertical: spacing.md,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: radius.lg,
                    backgroundColor: colors.surfaceSunken,
                    color: colors.text,
                    ...type.body,
                    ...rtlText,
                  }}
                />
                <PrimaryButton
                  label="استلام مع تسجيل السبب"
                  icon="checkmark.circle"
                  loading={takeover.isPending}
                  disabled={takeoverReason.trim().length < 3}
                  onPress={() =>
                    takeover.mutate(takeoverReason.trim(), {
                      onSuccess: () => setTakeoverReason(""),
                    })
                  }
                />
              </View>
            ) : (
              <InlineAlert
                tone="warning"
                message="هذا الحساب غير مرتبط بعضوية فريق نشطة، لذلك لا يمكنه استلام المحادثات."
              />
            )}
          </>
        ) : (
          <Composer
            key={`${id}:${forwardedDraft}`}
            conversationId={id}
            templateOnly={!isGroup && (messages?.length ?? 0) === 0}
            initialDraft={forwardedDraft}
            replyTarget={replyTarget}
            onClearReply={() => setReplyTarget(null)}
            customer={
              isGroup
                ? null
                : { phone: current.customer_phone, name: current.customer_name ?? null }
            }
          />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
