import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import * as Crypto from "expo-crypto";
import { useState } from "react";
import { Alert, Pressable, Share, Switch, Text, View } from "react-native";

import { PrimaryButton } from "@/components/primary-button";
import { InlineAlert } from "@/components/screen-state";
import { Card } from "@/components/ui/card";
import { TextAreaField } from "@/components/ui/field";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { hitSize, radius, rtlText, spacing, type } from "@/constants/theme";
import {
  LOYALTY_BUTTON_INVITE,
  LOYALTY_BUTTON_UPDATE,
  LOYALTY_CHAT_TEXT_MAX,
  LOYALTY_MESSAGE_MAX,
  LOYALTY_VISIT_MAX,
  arDate,
  arNumber as ar,
  bookingTotals,
  inviteText,
  programLines,
  rewardGivenNotice,
  trackCount,
  trackLine,
  visitNotice,
  type LoyaltyPanelData,
  type LoyaltyTrack,
} from "@/lib/loyalty-text";
import {
  useCreateLoyaltyCard,
  useLoyaltyAction,
  useLoyaltyCard,
  useSendLoyaltyInChat,
} from "@/lib/queries";
import { useTheme } from "@/providers/theme-provider";

/**
 * «بطاقة الولاء» on the customer profile and in the chat: the program, sending
 * her the card, «تسجيل زيارة» (from her Rekaz bookings), the reward, and the QR she scans with her own
 * camera to add it to Apple Wallet. Same endpoints as the web panel.
 *
 * True confirmation (AGENTS.md): the invite and every stamp notice open as an
 * editable text first, with the link the system adds shown as its own line.
 */

// Kiara Spa identity (from the logo): forest green, warm gold, ivory.
const GREEN = "#11361d";
const GOLD = "#d5c09a";
const GOLD_DEEP = "#9a7b48";
const IVORY = "#faf6ee";
const apiOrigin = (process.env.EXPO_PUBLIC_API_URL ?? "").replace(/\/$/, "");
/**
 * On Arabic phones React Native mirrors `row-reverse` and `textAlign: "right"`.
 * Pinning the direction keeps the card reading from the right on every phone.
 */
const FROM_RIGHT = { direction: "ltr" } as const;

/** The open chat, when this is shown inside one. */
export type LoyaltyChat = {
  conversationId: string;
  senderAccountId?: string;
  /** The number she sends from shows the link as a button (Meta only). */
  linkAsButton: boolean;
};

type ReviewOf =
  | { kind: "invite" }
  | { kind: "visit"; added: Record<LoyaltyTrack, number>; bookings: string[] }
  | { kind: "reward_redeemed"; track: LoyaltyTrack; rewardText: string };
type Review = ReviewOf & { idempotencyKey: string };

export function LoyaltyCardSection({
  phone,
  name,
  chat,
}: {
  phone: string;
  name: string | null;
  chat?: LoyaltyChat;
}) {
  const { colors } = useTheme();
  const query = useLoyaltyCard(phone);
  const create = useCreateLoyaltyCard(phone);
  const action = useLoyaltyAction(phone);
  const send = useSendLoyaltyInChat(chat?.conversationId ?? "", phone);
  const [showQr, setShowQr] = useState(false);
  const [picking, setPicking] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [draft, setDraft] = useState("");
  const [alsoInChat, setAlsoInChat] = useState(true);
  const [done, setDone] = useState<string | null>(null);

  const openReview = (next: ReviewOf, from: LoyaltyPanelData) => {
    if (!from.card) return;
    create.reset();
    action.reset();
    send.reset();
    setDone(null);
    setPicking(false);
    setAlsoInChat(true);
    setDraft(
      next.kind === "invite"
        ? inviteText(name ?? from.card.customerName, from.program, from.card)
        : next.kind === "visit"
          ? visitNotice(from.card, next.added)
          : rewardGivenNotice(next.rewardText),
    );
    setReview({ ...next, idempotencyKey: Crypto.randomUUID() });
  };

  // The link has to exist before she can approve the message that carries it.
  const startInvite = () => {
    if (query.data?.card) return openReview({ kind: "invite" }, query.data);
    create.mutate(name, {
      onSuccess: (made) => {
        openReview({ kind: "invite" }, made);
      },
    });
  };

  const title = (
    <View style={{ ...FROM_RIGHT, flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
      <IconSymbol name="checkmark.circle" size={18} color={colors.brand} />
      <Text style={{ flex: 1, ...type.headline, color: colors.text, ...rtlText }}>بطاقة الولاء</Text>
      {query.data?.card?.inWallet ? (
        <Text style={{ ...type.footnote, color: colors.success }}>في Apple Wallet</Text>
      ) : null}
    </View>
  );

  if (query.isError) {
    return (
      <Card>
        {title}
        <InlineAlert message={query.error.message} />
      </Card>
    );
  }
  if (!query.data) return null;

  const data = query.data;
  const card = data.card;
  const mutationError = (create.error ?? action.error ?? send.error) as Error | null;
  const program = (
    <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>
      {programLines(data.program, card).join("\n")}
      {data.program.terms ? `\n${data.program.terms}` : ""}
    </Text>
  );
  const feedback = (
    <>
      {done ? (
        <Text style={{ ...type.footnote, color: colors.success, ...rtlText }}>{done}</Text>
      ) : null}
      {mutationError ? <InlineAlert message={mutationError.message} /> : null}
    </>
  );

  if (!card) {
    return (
      <Card>
        {title}
        {data.enabled ? (
          program
        ) : (
          <Text style={{ ...type.footnote, color: colors.textTertiary, ...rtlText }}>
            برنامج الولاء متوقف من الإعدادات.
          </Text>
        )}
        {data.enabled && chat ? (
          <PrimaryButton
            label="إرسال بطاقة الولاء للعميلة"
            icon="paperplane.fill"
            loading={create.isPending}
            onPress={startInvite}
          />
        ) : null}
        {data.enabled ? (
          <PrimaryButton
            label={chat ? "إنشاء البطاقة بدون إرسال" : "إنشاء بطاقة ولاء"}
            icon="plus"
            variant={chat ? "outline" : "filled"}
            loading={create.isPending && !chat}
            disabled={create.isPending}
            onPress={() => create.mutate(name)}
          />
        ) : null}
        {feedback}
      </Card>
    );
  }

  // No Wallet on her phone means no lock-screen notice: offer the chat instead.
  const offerChat = Boolean(chat) && !card.inWallet;

  const expected = Object.fromEntries(card.tracks.map((track) => [track.key, track.stamps]));

  const confirmReview = () => {
    if (!review) return;
    const text = draft.trim();
    const inChat = (kind: "invite" | "update", onSuccess: () => void, onError?: () => void) =>
      send.mutate(
        {
          kind,
          body: text,
          senderAccountId: chat?.senderAccountId,
          idempotencyKey: review.idempotencyKey,
        },
        { onSuccess, onError },
      );
    if (review.kind === "invite") {
      inChat("invite", () => {
        setReview(null);
        setDone("أُرسلت البطاقة في المحادثة.");
      });
      return;
    }
    const saved = review.kind === "visit" ? "سُجّلت الزيارة" : "سُلّمت المكافأة";
    action.mutate(
      {
        cardId: card.id,
        ...(review.kind === "visit"
          ? { kind: "visit" as const, ...review.added, bookings: review.bookings }
          : { kind: "reward_redeemed" as const, track: review.track }),
        message: text || null,
        expected,
      },
      {
        onSuccess: () => {
          setReview(null);
          setDone(`${saved}.`);
          if (text && offerChat && alsoInChat) {
            inChat(
              "update",
              () => setDone(`${saved} وأُرسلت رسالة في المحادثة.`),
              () => setDone(`${saved}، لكن رسالة المحادثة لم تُرسل.`),
            );
          }
        },
        onError: () => setReview(null),
      },
    );
  };

  if (picking) {
    return (
      <Card>
        {title}
        <VisitPicker
          data={data}
          onBack={() => setPicking(false)}
          onNext={(added, bookings) => openReview({ kind: "visit", added, bookings }, data)}
        />
      </Card>
    );
  }

  if (review) {
    const isInvite = review.kind === "invite";
    const text = draft.trim();
    const pending = action.isPending || send.isPending;
    return (
      <Card>
        {title}
        <Text style={{ ...type.subheadStrong, color: colors.text, ...rtlText }}>
          {review.kind === "invite"
            ? "هذه الرسالة ستصل إلى العميلة"
            : review.kind === "visit"
              ? `تسجيل زيارة: ${addedLabel(review.added)}`
              : `تسليم المكافأة: ${review.rewardText}`}
        </Text>
        {isInvite ? (
          <Image
            source={{ uri: `${apiOrigin}/api/loyalty/invite-image` }}
            accessibilityLabel="صورة الدعوة: شعار كيارا سبا وأختام البطاقة"
            style={{ width: "100%", aspectRatio: 1.5, borderRadius: radius.lg, backgroundColor: IVORY }}
            contentFit="cover"
          />
        ) : (
          <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>
            {card.inWallet
              ? "يصلها هذا الإشعار على شاشة القفل من Apple Wallet. عدّليه إن أردتِ، أو امسحيه لتحديث البطاقة بدون إشعار."
              : "لم تضف بطاقتها إلى Apple Wallet، فلن يصلها إشعار على شاشة القفل. يظهر النص في صفحة بطاقتها."}
          </Text>
        )}
        <TextAreaField
          label={isInvite ? "نص الرسالة" : "نص الإشعار"}
          value={draft}
          onChangeText={setDraft}
          maxLength={isInvite ? LOYALTY_CHAT_TEXT_MAX : LOYALTY_MESSAGE_MAX}
          minHeight={isInvite ? 280 : 90}
        />
        {!isInvite && offerChat ? (
          <View style={{ ...FROM_RIGHT, flexDirection: "row-reverse", alignItems: "center", gap: spacing.md }}>
            <Text style={{ flex: 1, ...type.callout, color: colors.text, ...rtlText }}>
              إرسال النص نفسه كرسالة في المحادثة
            </Text>
            <Switch
              accessibilityLabel="إرسال النص نفسه كرسالة في المحادثة"
              value={alsoInChat}
              onValueChange={setAlsoInChat}
            />
          </View>
        ) : null}
        {isInvite || (offerChat && alsoInChat) ? (
          <View style={{ borderWidth: 1, borderStyle: "dashed", borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs }}>
            <Text style={{ ...type.footnote, color: colors.textTertiary, ...rtlText }}>
              {chat?.linkAsButton
                ? "يُضاف تلقائياً تحت الرسالة: زر يفتح بطاقتها"
                : "يُضاف تلقائياً في نهاية الرسالة: رابط بطاقتها، تضغط عليه لفتحها"}
            </Text>
            {chat?.linkAsButton ? (
              <Text style={{ ...type.calloutStrong, color: "#0284c7", textAlign: "center", padding: spacing.sm }}>
                {isInvite ? LOYALTY_BUTTON_INVITE : LOYALTY_BUTTON_UPDATE}
              </Text>
            ) : null}
            <Text selectable style={{ ...type.footnote, color: colors.brand }}>
              {card.link}
            </Text>
          </View>
        ) : null}
        <PrimaryButton
          label={
            isInvite
              ? "إرسال الآن"
              : review.kind === "visit"
                ? "تأكيد تسجيل الزيارة"
                : "تأكيد تسليم المكافأة"
          }
          icon={isInvite ? "paperplane.fill" : "checkmark"}
          loading={pending}
          disabled={isInvite && !text}
          onPress={confirmReview}
        />
        <PrimaryButton label="رجوع" variant="plain" silent disabled={pending}
          onPress={() => {
            setReview(null);
            if (review.kind === "visit") setPicking(true);
          }}
        />
        {feedback}
      </Card>
    );
  }

  const giveable = card.tracks
    .map((track) => {
      const held = card.held.find((reward) => reward.track === track.key);
      return held ?? (track.ready ? { track: track.key, rewardText: track.rewardText } : null);
    })
    .filter((reward) => reward !== null);
  const busy = action.isPending || send.isPending;
  const confirmUndo = () =>
    Alert.alert("إلغاء آخر زيارة مسجلة؟", undefined, [
      { text: "تراجع", style: "cancel" },
      {
        text: "تأكيد",
        style: "destructive",
        onPress: () => {
          setDone(null);
          action.mutate({ cardId: card.id, kind: "visit_undo", expected });
        },
      },
    ]);

  return (
    <Card>
      {title}

      <View style={{ ...FROM_RIGHT, backgroundColor: IVORY, borderColor: GOLD, borderWidth: 1, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm }}>
        <View style={{ flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "baseline" }}>
          <Text style={{ ...type.footnote, color: GOLD_DEEP, ...rtlText }}>{card.cardTitle}</Text>
          {card.welcome ? (
            <Text style={{ ...type.footnote, color: GREEN, fontWeight: "700" }}>
              {`خصم ${ar(card.welcome.percent)}٪ حتى ${arDate(card.welcome.until)}`}
            </Text>
          ) : null}
        </View>
        {card.tracks.map((track) => (
          <View key={track.key} style={{ gap: 6, marginTop: spacing.xs }}>
            <View style={{ flexDirection: "row-reverse", justifyContent: "space-between", alignItems: "baseline" }}>
              <Text style={{ ...type.subheadStrong, color: GREEN, ...rtlText }}>{track.title}</Text>
              <Text style={{ ...type.subheadStrong, color: GREEN }}>
                {`${ar(track.stamps)} / ${ar(track.required)}`}
              </Text>
            </View>
            <View style={{ flexDirection: "row-reverse", flexWrap: "wrap", gap: 6 }}>
              {Array.from({ length: track.required + 1 }, (_, i) => {
                const free = i === track.required;
                const on = free ? track.ready : i < track.stamps;
                return (
                  <View
                    key={i}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 15,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: on ? GREEN : "#fffdf8",
                      borderWidth: on ? 0 : 1,
                      borderColor: GOLD,
                      borderStyle: on ? "solid" : "dashed",
                    }}
                  >
                    <Text style={{ color: GOLD, fontWeight: "800" }}>{free ? "★" : on ? "✓" : ""}</Text>
                  </View>
                );
              })}
            </View>
            <Text style={{ ...type.footnote, color: track.ready ? GREEN : GOLD_DEEP, ...rtlText }}>
              {trackLine(track)}
            </Text>
          </View>
        ))}
      </View>

      {card.held.map((reward) => (
        <View key={reward.id} style={{ backgroundColor: GREEN, borderRadius: radius.md, padding: spacing.md }}>
          <Text style={{ ...type.subheadStrong, color: "#f1e2c4", ...rtlText }}>
            {`طلبت مكافأتها: ${reward.rewardText}${reward.until ? ` (حتى ${arDate(reward.until)})` : ""}. سلّميها في الزيارة القادمة.`}
          </Text>
        </View>
      ))}
      {program}
      {feedback}

      <PrimaryButton
        label="تسجيل زيارة"
        icon="plus"
        disabled={busy}
        onPress={() => {
          action.reset();
          setDone(null);
          setPicking(true);
        }}
      />
      {giveable.map((reward) => (
        <PrimaryButton
          key={reward.track}
          label={`تسليم المكافأة: ${reward.rewardText}`}
          icon="checkmark"
          tone="success"
          variant="tinted"
          disabled={busy}
          onPress={() =>
            openReview({ kind: "reward_redeemed", track: reward.track, rewardText: reward.rewardText }, data)
          }
        />
      ))}
      {chat ? (
        <PrimaryButton
          label="إرسال البطاقة في المحادثة"
          icon="paperplane.fill"
          variant="tinted"
          disabled={busy}
          onPress={startInvite}
        />
      ) : null}

      <View style={{ flexDirection: "row-reverse", gap: spacing.sm }}>
        <View style={{ flex: 1 }}>
          <PrimaryButton
            label={showQr ? "إخفاء الرمز" : "رمز QR"}
            icon="photo"
            variant="outline"
            onPress={() => setShowQr((v) => !v)}
          />
        </View>
        <View style={{ flex: 1 }}>
          <PrimaryButton
            label="مشاركة الرابط"
            icon="paperplane.fill"
            variant="outline"
            onPress={() => void Share.share({ message: card.link })}
          />
        </View>
      </View>

      {showQr ? (
        <View style={{ alignItems: "center", gap: spacing.sm, padding: spacing.md, backgroundColor: "#fff", borderRadius: radius.lg }}>
          <Image source={{ uri: `${apiOrigin}${card.qrUrl}` }} style={{ width: 220, height: 220 }} contentFit="contain" />
          <Text style={{ ...type.footnote, color: "#475569", textAlign: "center" }}>
            {data.walletReady
              ? "تفتح العميلة كاميرا جوالها على الرمز ثم «إضافة إلى Apple Wallet»"
              : "تفتح العميلة كاميرا جوالها على الرمز لتفتح بطاقتها"}
          </Text>
          <PrimaryButton
            label="نسخ الرابط"
            icon="doc"
            variant="plain"
            onPress={() => void Clipboard.setStringAsync(card.link)}
          />
        </View>
      ) : null}

      <View style={{ ...FROM_RIGHT, flexDirection: "row-reverse", justifyContent: "space-between" }}>
        <Text style={{ ...type.footnote, color: colors.textTertiary, ...rtlText }}>
          {`مجموع الزيارات ${ar(card.lifetimeVisits)} · مكافآت مستخدمة ${ar(card.rewardsRedeemed)}`}
        </Text>
        {card.canUndo ? (
          <Text
            onPress={busy ? undefined : confirmUndo}
            style={{ ...type.footnote, color: colors.danger }}
          >
            إلغاء آخر زيارة
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

const addedLabel = (added: Record<LoyaltyTrack, number>) =>
  (["services", "massage"] as const)
    .filter((track) => added[track] > 0)
    .map((track) => trackCount(track, added[track]))
    .join(" و");

/**
 * Step one of «تسجيل زيارة»: her bookings from Rekaz, the paid ones ticked, and
 * the two totals they come to. The totals can be changed by hand, for a visit
 * Rekaz does not know about or a service that should count differently.
 */
function VisitPicker({
  data,
  onBack,
  onNext,
}: {
  data: LoyaltyPanelData;
  onBack: () => void;
  onNext: (added: Record<LoyaltyTrack, number>, bookings: string[]) => void;
}) {
  const { colors } = useTheme();
  const [picked, setPicked] = useState(
    () => new Set(data.bookings.filter((booking) => booking.suggested).map((booking) => booking.id)),
  );
  const [added, setAdded] = useState(() => bookingTotals(data.bookings, picked));

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
    setAdded(bookingTotals(data.bookings, next));
  };
  const step = (track: LoyaltyTrack, by: number) =>
    setAdded((prev) => ({
      ...prev,
      [track]: Math.min(LOYALTY_VISIT_MAX, Math.max(0, prev[track] + by)),
    }));
  const stepper = (track: LoyaltyTrack, by: 1 | -1) => {
    const off = by < 0 ? added[track] === 0 : added[track] >= LOYALTY_VISIT_MAX;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={by > 0 ? "زيادة" : "إنقاص"}
        disabled={off}
        onPress={() => step(track, by)}
        style={{
          width: hitSize.min,
          height: hitSize.min,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: colors.border,
          alignItems: "center",
          justifyContent: "center",
          opacity: off ? 0.35 : 1,
        }}
      >
        <Text style={{ ...type.headline, color: colors.brand }}>{by > 0 ? "+" : "−"}</Text>
      </Pressable>
    );
  };

  return (
    <>
      <Text style={{ ...type.subheadStrong, color: colors.text, ...rtlText }}>ما الخدمات التي أخذتها؟</Text>
      {data.bookings.length === 0 ? (
        <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>
          لا توجد لها حجوزات جديدة في ركاز منذ إنشاء البطاقة. حددي العدد يدوياً.
        </Text>
      ) : null}
      {data.bookings.map((booking) => {
        const on = picked.has(booking.id);
        return (
          <Pressable
            key={booking.id}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            accessibilityLabel={booking.service}
            onPress={() => toggle(booking.id)}
            style={{
              ...FROM_RIGHT,
              flexDirection: "row-reverse",
              alignItems: "center",
              gap: spacing.md,
              minHeight: hitSize.min,
              padding: spacing.md,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: on ? colors.brand : colors.border,
            }}
          >
            <View
              style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                borderWidth: 1.5,
                borderColor: on ? colors.brand : colors.textTertiary,
                backgroundColor: on ? colors.brand : "transparent",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {on ? <Text style={{ color: colors.onBrand, fontWeight: "800" }}>✓</Text> : null}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ ...type.callout, color: colors.text, ...rtlText }}>
                {booking.service}
                {booking.quantity > 1 ? ` × ${ar(booking.quantity)}` : ""}
              </Text>
              <Text style={{ ...type.footnote, color: colors.textTertiary, ...rtlText }}>
                {`${arDate(booking.at)} · ${booking.paid ? "مدفوع" : "غير مدفوع بالكامل"}`}
              </Text>
            </View>
          </Pressable>
        );
      })}
      {(["services", "massage"] as const).map((track) => (
        <View key={track} style={{ ...FROM_RIGHT, flexDirection: "row-reverse", alignItems: "center", gap: spacing.md }}>
          <Text style={{ flex: 1, ...type.callout, color: colors.text, ...rtlText }}>
            {track === "services" ? "أختام الخدمات" : "أختام المساج"}
          </Text>
          {stepper(track, 1)}
          <Text style={{ ...type.headline, color: colors.text, minWidth: 24, textAlign: "center" }}>
            {ar(added[track])}
          </Text>
          {stepper(track, -1)}
        </View>
      ))}
      <PrimaryButton
        label="التالي: نص الإشعار"
        icon="checkmark"
        disabled={added.services + added.massage === 0}
        onPress={() => onNext(added, [...picked])}
      />
      <PrimaryButton label="رجوع" variant="plain" silent onPress={onBack} />
    </>
  );
}
