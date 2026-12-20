import { useQueryClient } from "@tanstack/react-query";
import { Link, Stack, useIsFocused, useRouter } from "expo-router";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  FlatList,
  ActivityIndicator,
  Pressable,
  RefreshControl,
  Text,
  TextInput,
  View,
} from "react-native";

import { Alert } from "@/lib/alert";
import {
  ConversationFiltersSheet,
  HANDLING_LABEL,
  activeFilterCount,
  conversationDateLabel,
} from "@/components/inbox/conversation-filters-sheet";
import { PrimaryButton } from "@/components/primary-button";
import { EmptyState, ErrorState, InlineAlert } from "@/components/screen-state";
import { Avatar } from "@/components/ui/avatar";
import { Badge, CountBadge, type BadgeTone } from "@/components/ui/badge";
import { IconSymbol, type IconName } from "@/components/ui/icon-symbol";
import { Segmented, type SegmentOption } from "@/components/ui/segmented";
import { SkeletonList } from "@/components/ui/skeleton";
import { TypingIndicator } from "@/components/typing-indicator";
import { hitSize, radius, rtlText, spacing, type } from "@/constants/theme";
import {
  bookingStageLabel,
  conversationListTimeLabel,
  contactOutcomeLabel,
  contactOutcomeTone,
  closedWithOutcome,
  csStatusLabel,
  csStatusTone,
  isWhatsAppReplyWindowOpen,
  WHATSAPP_REPLY_WINDOW_MS,
} from "@/lib/format";
import { canonicalPhone } from "@/lib/phone";
import {
  EMPTY_CONVERSATION_FILTERS,
  NEW_CONVERSATION_COUNT_KEY,
  useBootstrap,
  useClaimedConversationForPhone,
  useConversations,
  useReleaseAllConversations,
} from "@/lib/queries";
import { useTheme } from "@/providers/theme-provider";
import { useIsTyping } from "@/providers/inbox-live-provider";
import type {
  ConversationFilters,
  ConversationSummary,
  InboxView,
  LabelColor,
} from "@/types/api";

const views: SegmentOption<InboxView>[] = [
  { value: "all", label: "كل المحادثات" },
  { value: "today", label: "محادثات اليوم" },
  { value: "new", label: "جديد" },
  { value: "mine", label: "محادثاتي" },
  { value: "specialists", label: "الأخصائيات" },
  { value: "drivers", label: "السائقون" },
  { value: "groups", label: "المجموعات" },
  { value: "danger", label: "خطر" },
];

const keyOfConversation = (item: ConversationSummary) => item.id;

/** Re-evaluate once at the exact boundary; no once-a-minute list rerenders. */
function useWhatsAppReplyWindow(lastInboundAt: string | null) {
  const [expiredInboundAt, setExpiredInboundAt] = useState<string | null>(null);
  const open =
    lastInboundAt !== expiredInboundAt &&
    isWhatsAppReplyWindowOpen(lastInboundAt);

  useEffect(() => {
    if (!lastInboundAt) return;
    const inboundAt = Date.parse(lastInboundAt);
    if (!Number.isFinite(inboundAt)) return;
    const remaining = inboundAt + WHATSAPP_REPLY_WINDOW_MS - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(
      () => setExpiredInboundAt(lastInboundAt),
      remaining + 250,
    );
    return () => clearTimeout(timer);
  }, [lastInboundAt]);

  return open;
}

function UnknownPhoneRow({
  phone,
  loading,
  error,
  onStart,
}: {
  phone: string;
  loading: boolean;
  error: string | null;
  onStart: () => void;
}) {
  const { colors } = useTheme();

  return (
    <View
      testID="unknown-phone-result"
      style={{
        gap: spacing.md,
        padding: spacing.lg,
        borderWidth: 1,
        borderColor: colors.borderStrong,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: colors.surface,
      }}
    >
      <View
        style={{
          flexDirection: "row-reverse",
          alignItems: "center",
          gap: spacing.md,
        }}
      >
        <View
          style={{
            width: hitSize.comfortable,
            height: hitSize.comfortable,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: radius.full,
            backgroundColor: colors.brandSoft,
          }}
        >
          <IconSymbol name="phone" color={colors.onBrandSoft} size={20} />
        </View>

        <View style={{ flex: 1, gap: spacing.xs }}>
          <Text
            selectable
            style={{
              ...type.bodyStrong,
              color: colors.text,
              writingDirection: "ltr",
              textAlign: "right",
              fontVariant: ["tabular-nums"],
            }}
          >
            {phone}
          </Text>
          <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>
            لا توجد محادثة بهذا الرقم
          </Text>
        </View>

        <Pressable
          testID="start-conversation"
          accessibilityRole="button"
          accessibilityLabel={`بدء محادثة مع ${phone}`}
          accessibilityState={{ disabled: loading, busy: loading }}
          disabled={loading}
          onPress={onStart}
          style={({ pressed }) => ({
            minHeight: hitSize.min,
            flexDirection: "row-reverse",
            alignItems: "center",
            justifyContent: "center",
            gap: spacing.xs,
            paddingHorizontal: spacing.md,
            borderRadius: radius.full,
            backgroundColor: colors.brand,
            opacity: loading ? 0.55 : pressed ? 0.78 : 1,
          })}
        >
          {loading ? (
            <ActivityIndicator color={colors.onBrand} size="small" />
          ) : (
            <IconSymbol name="message.fill" color={colors.onBrand} size={16} />
          )}
          <Text style={{ ...type.caption, color: colors.onBrand, ...rtlText }}>
            {loading ? "فتح…" : "محادثة"}
          </Text>
        </Pressable>
      </View>

      {error ? <InlineAlert message={error} /> : null}
    </View>
  );
}

/** A readable fallback for media messages that have no caption of their own. */
const MEDIA_PREVIEW: Record<string, { label: string; icon: IconName }> = {
  voice: { label: "رسالة صوتية", icon: "mic" },
  audio: { label: "مقطع صوتي", icon: "waveform" },
  image: { label: "صورة", icon: "camera" },
  video: { label: "فيديو", icon: "photo" },
  document: { label: "ملف", icon: "doc" },
  file: { label: "ملف", icon: "doc" },
  sticker: { label: "ملصق", icon: "photo" },
  location: { label: "موقع", icon: "mappin.and.ellipse" },
  locationMessage: { label: "موقع", icon: "mappin.and.ellipse" },
  liveLocationMessage: { label: "موقع مباشر", icon: "mappin.and.ellipse" },
};
const LOCATION_PREVIEW_TYPES = new Set([
  "location",
  "locationMessage",
  "liveLocationMessage",
]);

const LABEL_TONE: Record<LabelColor, BadgeTone> = {
  slate: "neutral",
  red: "danger",
  amber: "warning",
  emerald: "success",
  blue: "info",
  indigo: "brand",
  fuchsia: "brand",
  rose: "danger",
};

/** WhatsApp-style delivery ticks for the latest outbound message. */
function DeliveryTicks({ status }: { status: string | null }) {
  const { colors } = useTheme();

  if (status === "failed") {
    return <IconSymbol name="exclamationmark.circle" color={colors.danger} size={14} />;
  }
  if (status === "queued") {
    return <IconSymbol name="clock" color={colors.textTertiary} size={13} />;
  }

  const hasSecondTick = status === "delivered" || status === "read" || status === "played";
  const tint = status === "read" || status === "played" ? colors.brand : colors.textTertiary;

  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <IconSymbol name="checkmark" color={tint} size={13} />
      {hasSecondTick ? (
        <View style={{ marginStart: -7 }}>
          <IconSymbol name="checkmark" color={tint} size={13} />
        </View>
      ) : null}
    </View>
  );
}

const ConversationRow = memo(function ConversationRow({
  conversation,
  staff,
  assigneeName,
}: {
  conversation: ConversationSummary;
  /** Which roster tab this row is being listed under, if any. */
  staff: "specialist" | "driver" | null;
  /** Human-readable owner resolved from the bootstrap team directory. */
  assigneeName: string | null;
}) {
  const { colors } = useTheme();
  // Subscribed here rather than passed down, so a keystroke in one chat wakes
  // that chat's row and leaves the other fifteen on screen untouched.
  const typing = useIsTyping(conversation.id);

  const isGroup = conversation.isGroup ?? false;
  const replyWindowOpen = useWhatsAppReplyWindow(conversation.last_inbound_at);
  // Driver and specialist chats run on the orders number, which has no
  // 24-hour window, so the badge would only ever show a lock that isn't there.
  const showReplyWindow = !isGroup && !staff;
  // Nobody owes a group a reply — chatter in it is not an unanswered customer —
  // so the overdue clock is off here, in the row's spoken label as well as its
  // badge.
  const overdue =
    !isGroup &&
    conversation.dangerMinutes !== null &&
    conversation.dangerMinutes >= 6;
  const unread = conversation.unread_count ?? 0;
  // A group's "phone" is its jid, which is not something to show anybody — an
  // unnamed group says so instead.
  const displayName =
    conversation.customer_name || (isGroup ? "مجموعة" : conversation.customer_phone);
  const lastMessage = conversation.lastMessage ?? null;
  const mediaPreview = lastMessage ? MEDIA_PREVIEW[lastMessage.messageType] : undefined;
  // Prefer a real caption when media has one. Unknown text-bearing message
  // types (for example reactions) remain readable instead of exposing an
  // internal provider type to the employee.
  const previewBody = lastMessage
    ? LOCATION_PREVIEW_TYPES.has(lastMessage.messageType)
      ? mediaPreview?.label || "موقع"
      : lastMessage.text || mediaPreview?.label || ""
    : isGroup
      ? ""
      : conversation.customer_phone;
  // In a group every line is from someone different, so the row names them —
  // without it the preview reads as one person talking to themselves.
  const speaker = isGroup ? lastMessage?.participantName?.trim() : null;
  const previewText = speaker ? `${speaker}: ${previewBody}` : previewBody;

  return (
    // `asChild` keeps the row a real View tree. A plain <Link> renders its
    // children inside a <Text>, which drops the flex layout.
    <Link href={{ pathname: "/conversation/[id]", params: { id: conversation.id } }} asChild>
      <Pressable
        testID={`conversation-row-${conversation.id}`}
        accessibilityRole="button"
        accessibilityLabel={`محادثة ${displayName}${assigneeName ? `، الموظفة ${assigneeName}` : ""}${unread ? `، ${unread} رسائل غير مقروءة` : ""}${
          !showReplyWindow
            ? ""
            : replyWindowOpen
              ? "، داخل نافذة الأربع وعشرين ساعة"
              : "، خارج نافذة الأربع وعشرين ساعة"
        }${
          overdue ? "، تنتظر ردًا" : ""
        }`}
      >
        {({ pressed }) => (
          <View
            style={{
              flexDirection: "row-reverse",
              alignItems: "center",
              gap: spacing.md,
              minHeight: 80,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
              backgroundColor: pressed ? colors.surfaceSunken : colors.surface,
            }}
          >
            <Avatar
              name={displayName}
              seed={conversation.customer_phone}
              size={56}
            />

            <View style={{ flex: 1, gap: spacing.xs }}>
              <View
                style={{
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  gap: spacing.sm,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    ...type.bodyStrong,
                    color: colors.text,
                    ...rtlText,
                  }}
                >
                  {displayName}
                </Text>
                <Text
                  style={{
                    ...type.caption,
                    fontWeight: "400",
                    color: overdue
                      ? colors.danger
                      : unread
                        ? colors.brand
                        : colors.textTertiary,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {conversationListTimeLabel(lastMessage?.at ?? conversation.last_message_at)}
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  gap: spacing.xs,
                  minHeight: 22,
                }}
              >
                {typing ? (
                  <TypingIndicator />
                ) : (
                  <>
                    {lastMessage?.role === "agent" ? (
                      <DeliveryTicks status={lastMessage.deliveryStatus} />
                    ) : null}
                    {mediaPreview ? (
                      <IconSymbol
                        name={mediaPreview.icon}
                        color={colors.textTertiary}
                        size={15}
                      />
                    ) : null}
                    <Text
                      numberOfLines={1}
                      style={{
                        flex: 1,
                        ...type.footnote,
                        color: unread ? colors.text : colors.textSecondary,
                        ...rtlText,
                      }}
                    >
                      {previewText}
                    </Text>
                  </>
                )}

                {unread ? (
                  <CountBadge count={unread} />
                ) : null}
              </View>

              <View
                style={{
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: spacing.xs,
                  paddingTop: spacing.xs,
                }}
              >
                {showReplyWindow ? (
                  <Badge
                    tone={replyWindowOpen ? "success" : "warning"}
                    icon={replyWindowOpen ? "clock" : "lock"}
                    label={
                      replyWindowOpen ? "داخل 24 ساعة" : "خارج 24 ساعة"
                    }
                  />
                ) : null}
                {!isGroup && conversation.assigned_to ? (
                  <Badge
                    tone="info"
                    icon="person.crop.circle"
                    label={`الموظفة: ${assigneeName ?? "غير معروفة"}`}
                  />
                ) : null}
                {/* Only once somebody owns it. "جاري المحادثة" on a thread no
                    employee has claimed says a conversation is underway when
                    nobody is having it — the "غير مستلمة" badge below is the
                    true state. Groups have no lifecycle at all. */}
                {isGroup ||
                !conversation.assigned_to ||
                closedWithOutcome(conversation.csStatus, conversation.contactOutcome) ? null : (
                  <Badge
                    label={csStatusLabel[conversation.csStatus]}
                    tone={csStatusTone[conversation.csStatus]}
                  />
                )}
                {conversation.bookingStage ? (
                  <Badge
                    label={bookingStageLabel[conversation.bookingStage]}
                    tone="neutral"
                  />
                ) : null}
                {conversation.contactOutcome ? (
                  <Badge
                    label={contactOutcomeLabel[conversation.contactOutcome]}
                    tone={contactOutcomeTone[conversation.contactOutcome]}
                  />
                ) : null}
                {isGroup ? (
                  // Groups are nobody's ticket, so the unclaimed warning below
                  // would be permanent and meaningless on every one of them.
                  <Badge tone="brand" icon="person.2" label="مجموعة" />
                ) : staff === "specialist" ? (
                  <Badge tone="brand" icon="sparkles" label="أخصائية" />
                ) : staff === "driver" ? (
                  <Badge tone="brand" icon="car" label="سائق" />
                ) : !conversation.assigned_to ? (
                  <Badge tone="warning" icon="person.crop.circle" label="غير مستلمة" />
                ) : null}
                {overdue ? (
                  <Badge tone="danger" icon="hourglass" label="تنتظر ردًا" />
                ) : null}
                {/* Otherwise the thread reads as ignored: the reply exists,
                    it was just typed on the phone and never recorded here. */}
                {conversation.handledOnWhatsApp && !isGroup ? (
                  <Badge tone="info" icon="message" label="رُدّ من واتساب" />
                ) : null}
                {conversation.labels?.map((label) => (
                  <Badge
                    key={label.id}
                    label={label.name}
                    tone={LABEL_TONE[label.color]}
                  />
                ))}
              </View>
            </View>

            {/* Keep the divider under the text, rather than cutting through
                the avatar column, like a native messaging list. */}
            <View
              pointerEvents="none"
              style={{
                position: "absolute",
                bottom: 0,
                left: spacing.lg,
                right: spacing.lg + 56 + spacing.md,
                height: 1,
                backgroundColor: colors.border,
              }}
            />
          </View>
        )}
      </Pressable>
    </Link>
  );
});

export default function InboxScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const android = process.env.EXPO_OS === "android";
  // Opens on what is waiting for a reply. The full archive and the other
  // queues are one tap away in the same control.
  const [view, setView] = useState<InboxView>("new");
  const [search, setSearch] = useState("");
  // The web inbox's status/section/label dropdowns, folded into one sheet.
  const [filters, setFilters] = useState<ConversationFilters>(
    EMPTY_CONVERSATION_FILTERS,
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  // The server classifies the full inbox for each search. Wait for a brief
  // typing pause so a phone number does not create a request per digit.
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 350);
    return () => clearTimeout(timer);
  }, [search]);
  // Off screen (inside a chat, on another tab) the list stops refreshing on
  // every message and catches up once when it is shown again.
  const isFocused = useIsFocused();
  const conversations = useConversations(view, debouncedSearch.trim(), {
    filters,
    subscribed: isFocused,
  });
  const startChat = useClaimedConversationForPhone();
  const releaseAll = useReleaseAllConversations();
  const bootstrap = useBootstrap();
  const bootstrapLabels = bootstrap.data?.labels;
  const labels = useMemo(() => bootstrapLabels ?? [], [bootstrapLabels]);
  const assignees = useMemo(
    () =>
      new Map(
        (bootstrap.data?.agents ?? []).map((agent) => [
          agent.id,
          agent.fullName?.trim() || agent.email?.trim() || "موظفة",
        ]),
      ),
    [bootstrap.data?.agents],
  );
  const activeFilters = activeFilterCount(filters);

  // Chips for what is currently on, each one its own way back out.
  const filterChips = useMemo(() => {
    const chips: { key: string; label: string; clear: () => void }[] = [];
    if (filters.status) {
      chips.push({
        key: "status",
        label: csStatusLabel[filters.status],
        clear: () => setFilters((current) => ({ ...current, status: null })),
      });
    }
    if (filters.contactOutcome) {
      chips.push({
        key: "outcome",
        label: contactOutcomeLabel[filters.contactOutcome],
        clear: () =>
          setFilters((current) => ({ ...current, contactOutcome: null })),
      });
    }
    if (filters.section) {
      chips.push({
        key: "section",
        label:
          filters.section === "orders"
            ? "قسم الطلبات"
            : filters.section === "replies"
              ? "قسم الردود"
              : "قسم الشكاوى",
        clear: () => setFilters((current) => ({ ...current, section: null })),
      });
    }
    if (filters.labelId) {
      const name =
        labels.find((label) => label.id === filters.labelId)?.name ?? "تصنيف";
      chips.push({
        key: "label",
        label: name,
        clear: () => setFilters((current) => ({ ...current, labelId: null })),
      });
    }
    if (filters.bookingStage) {
      chips.push({
        key: "stage",
        label: bookingStageLabel[filters.bookingStage],
        clear: () => setFilters((current) => ({ ...current, bookingStage: null })),
      });
    }
    if (filters.handling) {
      chips.push({
        key: "handling",
        label: HANDLING_LABEL[filters.handling],
        clear: () => setFilters((current) => ({ ...current, handling: null })),
      });
    }
    if (filters.date) {
      chips.push({
        key: "date",
        label: conversationDateLabel(filters.date),
        clear: () => setFilters((current) => ({ ...current, date: null })),
      });
    }
    return chips;
  }, [filters, labels]);

  const firstPage = conversations.data?.pages[0];
  const counts = firstPage?.counts;
  // The tab badge reads the same number; while the inbox is loading lists
  // anyway, hand it over instead of letting the badge ask the server again.
  // Only an unfiltered list counts the whole inbox.
  const queryClient = useQueryClient();
  const unfilteredNew =
    firstPage && !firstPage.query && !Object.values(filters).some(Boolean)
      ? counts?.new
      : undefined;
  useEffect(() => {
    if (unfilteredNew !== undefined) {
      queryClient.setQueryData(NEW_CONVERSATION_COUNT_KEY, unfilteredNew);
    }
  }, [queryClient, unfilteredNew]);
  const items = useMemo(() => {
    const seen = new Set<string>();
    return (conversations.data?.pages ?? [])
      .flatMap((page) => page.conversations.items)
      .filter((conversation) => {
        if (seen.has(conversation.id)) return false;
        seen.add(conversation.id);
        return true;
      });
  }, [conversations.data?.pages]);
  const total = firstPage?.conversations.total ?? items.length;
  const showSkeleton = conversations.isLoading && items.length === 0;
  const staffView =
    view === "specialists" ? "specialist" : view === "drivers" ? "driver" : null;
  const searchedPhone = useMemo(
    () => canonicalPhone(debouncedSearch.trim()),
    [debouncedSearch],
  );
  // `query` guards against React Query's placeholder rows from the previous
  // keystroke. Until the server has answered for this exact input, we do not
  // claim that the number is absent.
  const unknownPhone =
    searchedPhone &&
    firstPage?.query === debouncedSearch.trim() &&
    firstPage.exactPhoneMatch === null
      ? searchedPhone
      : null;
  const startError =
    unknownPhone && startChat.variables?.phone === unknownPhone
      ? (startChat.error?.message ?? null)
      : null;

  const startConversation = useCallback(
    (phone: string) => {
      if (startChat.isPending) return;
      startChat.mutate(
        { phone },
        {
          onSuccess: ({ conversationId }) =>
            router.push({
              pathname: "/conversation/[id]",
              params: { id: conversationId },
            }),
        },
      );
    },
    [router, startChat],
  );

  const confirmReleaseAll = useCallback(() => {
    if (releaseAll.isPending) return;
    Alert.alert(
      "إطلاق جميع محادثاتك؟",
      "ستعود كل المحادثات المستلمة بواسطتك إلى قائمة غير المستلمة، وأي رسالة جديدة من العميلة ستظهر كمحادثة جديدة متاحة للفريق.",
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "إطلاق جميع المحادثات",
          style: "destructive",
          onPress: () =>
            releaseAll.mutate(
              { scope: "mine" },
              {
                onSuccess: ({ count }) =>
                  Alert.alert(
                    "تم الإطلاق",
                    count
                      ? `تم إطلاق ${count.toLocaleString("ar")} محادثة.`
                      : "لا توجد محادثات مستلمة لإطلاقها.",
                  ),
                onError: (error) =>
                  Alert.alert("تعذّر إطلاق المحادثات", error.message),
              },
            ),
        },
      ],
    );
  }, [releaseAll]);

  /**
   * Hoisted so the memo on ConversationRow actually holds — an arrow declared
   * in JSX is a new function on every render, which makes every row prop
   * "changed" no matter what memo does.
   *
   * Keep the cell itself stable. Virtualized cells remount as the user scrolls;
   * entrance and exit fades replayed for every remount and delayed recycling.
   */
  const renderRow = useCallback(
    ({ item }: { item: ConversationSummary }) => (
      <ConversationRow
        conversation={item}
        staff={staffView}
        assigneeName={item.assigned_to ? assignees.get(item.assigned_to) ?? null : null}
      />
    ),
    [assignees, staffView],
  );

  return (
    <>
      <Stack.Screen
        options={{
          // The native-stack header search control is iOS-only. Android gets
          // the always-visible field in the list header below.
          headerSearchBarOptions: android
            ? undefined
            : {
                placeholder: "بحث بالاسم أو رقم الجوال",
                onChangeText: (event) => setSearch(event.nativeEvent.text),
                onClose: () => setSearch(""),
                hideWhenScrolling: false,
              },
        }}
      />

      <FlatList
        testID="conversation-list"
        contentInsetAdjustmentBehavior="automatic"
        data={items}
        keyExtractor={keyOfConversation}
        renderItem={renderRow}
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={7}
        removeClippedSubviews={process.env.EXPO_OS === "android"}
        contentContainerStyle={{
          paddingBottom: spacing.lg,
          flexGrow: 1,
        }}
        keyboardDismissMode="on-drag"
        ListHeaderComponent={
          <View
            style={{
              gap: spacing.md,
              paddingHorizontal: spacing.lg,
              paddingTop: spacing.lg,
              paddingBottom: spacing.md,
            }}
          >
            {android ? (
              <View
                style={{
                  minHeight: hitSize.comfortable,
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  gap: spacing.sm,
                  paddingHorizontal: spacing.md,
                  borderRadius: radius.lg,
                  borderCurve: "continuous",
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface,
                }}
              >
                <IconSymbol
                  name="magnifyingglass"
                  color={colors.textTertiary}
                  size={18}
                />
                <TextInput
                  testID="conversation-search"
                  accessibilityLabel="بحث في المحادثات"
                  placeholder="بحث بالاسم أو رقم الجوال"
                  placeholderTextColor={colors.textTertiary}
                  value={search}
                  onChangeText={setSearch}
                  returnKeyType="search"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={{
                    flex: 1,
                    minHeight: hitSize.comfortable,
                    ...type.body,
                    color: colors.text,
                    ...rtlText,
                  }}
                />
                {search ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="مسح البحث"
                    hitSlop={8}
                    onPress={() => setSearch("")}
                    style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
                  >
                    <IconSymbol
                      name="xmark"
                      color={colors.textTertiary}
                      size={19}
                    />
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {/* The inbox views, plus the way into everything the web keeps in
                dropdowns next to its search box. */}
            <View
              style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}
            >
              <View style={{ flex: 1 }}>
                <Segmented
                  accessibilityLabel="تصفية المحادثات"
                  options={views.map((option) => ({
                    ...option,
                    count: counts?.[option.value],
                  }))}
                  value={view}
                  onChange={setView}
                  layout="scroll"
                />
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  activeFilters
                    ? `تصفية متقدمة، ${activeFilters} مطبّقة`
                    : "تصفية متقدمة"
                }
                onPress={() => setFiltersOpen(true)}
                style={({ pressed }) => ({
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  gap: spacing.xs,
                  minHeight: hitSize.min,
                  paddingHorizontal: spacing.md,
                  borderRadius: radius.full,
                  borderWidth: activeFilters ? 1.5 : 1,
                  borderColor: activeFilters ? colors.brand : colors.border,
                  backgroundColor: activeFilters
                    ? colors.brandSoft
                    : pressed
                      ? colors.surfaceSunken
                      : colors.surface,
                })}
              >
                <IconSymbol
                  name="slider.horizontal.3"
                  color={activeFilters ? colors.brand : colors.textSecondary}
                  size={17}
                />
                {activeFilters ? (
                  <Text
                    style={{
                      ...type.caption,
                      color: colors.onBrandSoft,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {activeFilters}
                  </Text>
                ) : null}
              </Pressable>
            </View>

            {bootstrap.data?.session.teamMemberId ? (
              <PrimaryButton
                testID="release-all-conversations"
                label="إطلاق جميع المحادثات"
                loading={releaseAll.isPending}
                loadingLabel="جارٍ إطلاق المحادثات…"
                icon="person.crop.circle.badge.xmark"
                variant="outline"
                tone="danger"
                onPress={confirmReleaseAll}
              />
            ) : null}

            {filterChips.length ? (
              <View
                style={{
                  flexDirection: "row-reverse",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: spacing.sm,
                }}
              >
                {filterChips.map((chip) => (
                  <Pressable
                    key={chip.key}
                    accessibilityRole="button"
                    accessibilityLabel={`إزالة تصفية ${chip.label}`}
                    onPress={chip.clear}
                    style={({ pressed }) => ({
                      flexDirection: "row-reverse",
                      alignItems: "center",
                      gap: spacing.xs,
                      minHeight: hitSize.min - 10,
                      paddingHorizontal: spacing.md,
                      borderRadius: radius.full,
                      backgroundColor: colors.brandSoft,
                      opacity: pressed ? 0.6 : 1,
                    })}
                  >
                    <Text style={{ ...type.caption, color: colors.onBrandSoft, ...rtlText }}>
                      {chip.label}
                    </Text>
                    <IconSymbol name="xmark" color={colors.onBrandSoft} size={11} />
                  </Pressable>
                ))}
              </View>
            ) : null}

            {unknownPhone ? (
              <UnknownPhoneRow
                phone={unknownPhone}
                loading={
                  startChat.isPending && startChat.variables?.phone === unknownPhone
                }
                error={startError}
                onStart={() => startConversation(unknownPhone)}
              />
            ) : null}

            {showSkeleton ? <SkeletonList count={6} /> : null}
          </View>
        }
        ListEmptyComponent={
          showSkeleton || unknownPhone ? null : conversations.isError ? (
            <ErrorState
              message={conversations.error.message}
              onRetry={() => void conversations.refetch()}
            />
          ) : debouncedSearch.trim() ? (
            <EmptyState
              icon="magnifyingglass"
              title="لا توجد نتائج"
              detail={`لم نعثر على محادثة تطابق «${debouncedSearch.trim()}».`}
            />
          ) : (
            <EmptyState
              icon="tray"
              title="لا توجد محادثات"
              detail={
                view === "specialists"
                  ? "لا توجد محادثات لأرقام الأخصائيات المحفوظة."
                  : view === "drivers"
                    ? "لا توجد محادثات لأرقام السائقين المحفوظة."
                    : view === "groups"
                      ? "لم تصل رسائل من أي مجموعة بعد."
                      : "لا توجد محادثات مطابقة لهذا الفلتر حاليًا."
              }
            />
          )
        }
        ListFooterComponent={
          items.length ? (
            <View
              style={{
                gap: spacing.sm,
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.lg,
              }}
            >
              {conversations.isFetchNextPageError ? (
                <InlineAlert message={conversations.error.message} />
              ) : null}
              <View
                style={{
                  flexDirection: "row-reverse",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: spacing.sm,
                }}
              >
                <IconSymbol name="info.circle" color={colors.textTertiary} size={15} />
                <Text style={{ ...type.footnote, color: colors.textTertiary, ...rtlText }}>
                  يتم عرض {items.length} من {total} محادثة
                </Text>
              </View>
              {conversations.hasNextPage ? (
                <PrimaryButton
                  testID="conversations-load-more"
                  label="عرض المزيد"
                  icon="plus"
                  variant="tinted"
                  loading={conversations.isFetchingNextPage}
                  onPress={() => void conversations.fetchNextPage()}
                />
              ) : null}
            </View>
          ) : null
        }
        refreshControl={
          <RefreshControl
            refreshing={conversations.isRefetching}
            onRefresh={() => void conversations.refetch()}
            tintColor={colors.brand}
          />
        }
      />

      <ConversationFiltersSheet
        open={filtersOpen}
        filters={filters}
        labels={labels}
        onClose={() => setFiltersOpen(false)}
        onChange={setFilters}
      />
    </>
  );
}
