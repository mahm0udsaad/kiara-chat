import { router } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import { labelColor } from "@/components/conversation-actions-button";
import { PrimaryButton } from "@/components/primary-button";
import { ReportGroup, RowDivider } from "@/components/reports/report-rows";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { numeric, radius, rtlText, spacing, type } from "@/constants/theme";
import { dayKeyFromToday } from "@/lib/calendar";
import { relativeTimeLabel } from "@/lib/format";
import { REPORT_LOCALE, reportInteger } from "@/lib/operations-report";
import { useDailySummaries, useGenerateDailySummary } from "@/lib/queries";
import { useTheme } from "@/providers/theme-provider";
import type { DailyBookingOutcomes, DailySummaryChat, SavedDailySummary } from "@/types/api";

const timeLabel = new Intl.DateTimeFormat(REPORT_LOCALE, { timeZone: "Asia/Riyadh", hour: "numeric", minute: "2-digit" });
const dayLabel = new Intl.DateTimeFormat(REPORT_LOCALE, { timeZone: "Asia/Riyadh", weekday: "long", day: "numeric", month: "long" });
const formatDay = (day: string) => dayLabel.format(new Date(`${day}T12:00:00+03:00`));
const keyOf = (item: SavedDailySummary) => item.id ?? item.createdAt;

/** A customer's name as a tappable chip that opens her chat. */
function ChatChips({ chats, max = 5 }: { chats: DailySummaryChat[]; max?: number }) {
  const { colors } = useTheme();
  const [all, setAll] = useState(false);
  if (!chats.length) return null;
  const shown = all ? chats : chats.slice(0, max);
  return (
    <View style={{ flexDirection: "row-reverse", flexWrap: "wrap", gap: spacing.xs }}>
      {shown.map((chat) => (
        <Pressable
          key={chat.conversationId}
          accessibilityRole="link"
          accessibilityLabel={`فتح محادثة ${chat.customerName ?? "العميلة"}`}
          onPress={() => router.push({ pathname: "/conversation/[id]", params: { id: chat.conversationId } })}
          style={({ pressed }) => ({
            paddingHorizontal: spacing.sm,
            paddingVertical: 4,
            borderRadius: radius.full,
            backgroundColor: colors.brandSoft,
            opacity: pressed ? 0.65 : 1,
          })}
        >
          <Text style={{ ...type.caption, color: colors.brand }}>{chat.customerName?.trim() || "عميلة"}</Text>
        </Pressable>
      ))}
      {chats.length > max && !all ? (
        <Pressable accessibilityRole="button" onPress={() => setAll(true)} style={{ paddingVertical: 4 }}>
          <Text style={{ ...type.caption, color: colors.textSecondary }}>+{reportInteger.format(chats.length - max)}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Block({ children }: { children: React.ReactNode }) {
  return <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.xs }}>{children}</View>;
}

function BookingOutcomes({ outcomes }: { outcomes: DailyBookingOutcomes | null }) {
  const { colors } = useTheme();
  return (
    <>
      <Block>
        <Text style={{ ...type.subheadStrong, ...rtlText, color: colors.text }}>نتائج الحجز</Text>
        {outcomes ? (
          <>
            <Text selectable style={{ ...type.bodyStrong, ...rtlText, ...numeric, color: colors.text }}>
              {reportInteger.format(outcomes.notBooked)} لم يحجزن من أصل {reportInteger.format(outcomes.contacted)} تواصلن
            </Text>
            <Text style={{ ...type.footnote, ...rtlText, ...numeric, color: colors.textSecondary }}>
              {reportInteger.format(outcomes.booked)} حجزن · {reportInteger.format(outcomes.pending.length)} قيد المتابعة
            </Text>
            <Text style={{ ...type.caption, ...rtlText, color: colors.textSecondary }}>
              {outcomes.teamFunnel ? "نفس قائمة «لم يحجزن» في عملاء اليوم، وتشمل الحالات قيد المتابعة. تم التحقق من الحجوزات في ركاز." : "مطابقة برقم الجوال مع حجوزات ركاز خلال الفترة الموضحة."}
            </Text>
          </>
        ) : (
          <Text style={{ ...type.footnote, ...rtlText, color: colors.warning }}>تعذّرت مطابقة الحجوزات مع ركاز.</Text>
        )}
      </Block>
      {outcomes ? (
        <>
          {[
            ...outcomes.reasons,
            { label: "السبب غير واضح", chats: outcomes.unknown },
            { label: "قيد المتابعة", chats: outcomes.pending },
          ].filter(({ chats }) => chats.length > 0).map(({ label, chats }) => (
            <Block key={label}>
              <Text style={{ ...type.callout, ...rtlText, ...numeric, color: colors.text }}>
                {label} · {reportInteger.format(chats.length)}
              </Text>
              {chats.map((chat) => (
                <View key={chat.conversationId} style={{ gap: spacing.xs }}>
                  <ChatChips chats={[chat]} />
                  {chat.followUp ? (
                    <>
                      <Text style={{ ...type.footnote, ...rtlText, color: colors.text }}>بانتظار: {chat.followUp.waitingFor}</Text>
                      <Text style={{ ...type.footnote, ...rtlText, color: colors.text }}>خطوة الفريق: {chat.followUp.nextAction}</Text>
                    </>
                  ) : null}
                  {chat.evidence ? (
                    <Text style={{ ...type.footnote, ...rtlText, color: colors.textSecondary }}>«{chat.evidence}»</Text>
                  ) : null}
                </View>
              ))}
            </Block>
          ))}
        </>
      ) : null}
      <RowDivider />
    </>
  );
}

/**
 * The AI read of the day's chats and their labels. Only the button writes
 * one; every run is kept, the newest opens, and earlier runs are listed.
 */
export function DailySummaryCard() {
  const { colors } = useTheme();
  const day = dayKeyFromToday(0);
  const query = useDailySummaries();
  const generate = useGenerateDailySummary(day);
  const { isPending } = generate;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const history = query.data?.history ?? (query.data?.saved ? [query.data.saved] : []);
  const saved = history.find((item) => keyOf(item) === selectedKey) ?? history[0] ?? null;
  const earlier = history.filter((item) => item !== saved);

  const summary = saved?.summary ?? null;
  const severity = {
    high: { label: "عاجل", color: colors.danger },
    medium: { label: "مهم", color: colors.warning },
    low: { label: "للمتابعة", color: colors.textSecondary },
  } as const;
  const text = (style: object, color = colors.text) => ({ ...style, ...rtlText, color });

  return (
    <ReportGroup
      title="تحليل المحادثات بالذكاء الاصطناعي"
      description={
        saved
          ? `${formatDay(saved.summary.day)} · حتى ${timeLabel.format(new Date(saved.summary.coveredUntil))} · حُلّل ${relativeTimeLabel(saved.createdAt)}`
          : "يقرأ محادثات اليوم وتصنيفاتها ويخبرك بما يحدث. اضغطي الزر للتحليل."
      }
      accessory={<IconSymbol name="sparkles" size={18} color={colors.brand} />}
      footer={
        <PrimaryButton
          testID="daily-summary-analyze"
          label="حلّلي محادثات اليوم"
          icon="sparkles"
          loading={isPending}
          loadingLabel="جارٍ التحليل…"
          onPress={() => {
            setSelectedKey(null);
            generate.mutate();
          }}
        />
      }
    >
      {query.isLoading ? (
        <Block>
          <ActivityIndicator color={colors.brand} />
        </Block>
      ) : null}
      {isPending ? (
        <Block>
          <Text style={text(type.footnote, colors.brand)}>جارٍ قراءة محادثات اليوم… قد يستغرق ذلك حتى دقيقة. يبقى التحليل السابق محفوظًا.</Text>
        </Block>
      ) : null}
      {generate.isError || query.isError ? (
        <Block>
          <Text style={text(type.footnote, colors.danger)}>
            {(generate.error ?? query.error)?.message || "تعذّر التحليل"}
          </Text>
        </Block>
      ) : null}

      {summary ? (
        <>
          {summary.bookingOutcomes !== undefined ? <BookingOutcomes outcomes={summary.bookingOutcomes} /> : null}
          {summary.aiUnavailable ? (
            <Block>
              <Text style={text(type.footnote, colors.warning)}>
                لم يكتمل تحليل الذكاء الاصطناعي هذه المرة؛ الأرقام صحيحة. أعيدي التحليل بعد قليل.
              </Text>
            </Block>
          ) : null}
          {summary.headline ? (
            <Block>
              <Text selectable style={text(type.bodyStrong)}>{summary.headline}</Text>
              {summary.overview ? <Text selectable style={text(type.subhead, colors.textSecondary)}>{summary.overview}</Text> : null}
            </Block>
          ) : null}
          <Block>
            <Text selectable style={{ ...text(type.footnote, colors.textSecondary), ...numeric }}>
              {reportInteger.format(summary.facts.chats)} محادثة · {reportInteger.format(summary.facts.newCustomers)} عميلة جديدة ·{" "}
              {reportInteger.format(summary.facts.customerMessages)} رسالة عميلات · {reportInteger.format(summary.facts.staffReplies)} رد موظفات
            </Text>
            {summary.facts.waitingNow.length ? (
              <Text style={{ ...text(type.subheadStrong, colors.warning), ...numeric }}>
                {reportInteger.format(summary.facts.waitingNow.length)} محادثة تنتظر ردًا من الفريق الآن
              </Text>
            ) : null}
          </Block>

          {summary.attention.length ? (
            <>
              <RowDivider />
              <Block>
                <Text style={text(type.subheadStrong)}>يحتاج انتباهك</Text>
              </Block>
              {summary.attention.map((item, index) => (
                <Block key={`${item.chat.conversationId}-${index}`}>
                  <Text style={text(type.caption, severity[item.severity].color)}>{severity[item.severity].label}</Text>
                  <Text selectable style={text(type.subhead)}>{item.reason}</Text>
                  {item.suggestedAction ? (
                    <Text selectable style={text(type.footnote, colors.textSecondary)}>المطلوب: {item.suggestedAction}</Text>
                  ) : null}
                  <ChatChips chats={[item.chat]} />
                </Block>
              ))}
            </>
          ) : null}

          {summary.labels.length || summary.unlabelled.count ? (
            <>
              <RowDivider />
              <Block>
                <Text style={text(type.subheadStrong)}>ما يحدث تحت كل تصنيف</Text>
              </Block>
              {summary.labels.map((label) => (
                <Block key={label.id}>
                  <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
                    <View style={{ width: 10, height: 10, borderRadius: radius.full, backgroundColor: labelColor(label.color, colors) }} />
                    <Text style={{ ...text(type.callout), flex: 1 }}>{label.name}</Text>
                    <Text style={{ ...type.calloutStrong, ...numeric, color: colors.brand }}>{reportInteger.format(label.count)}</Text>
                  </View>
                  {label.summary ? <Text selectable style={text(type.footnote, colors.textSecondary)}>{label.summary}</Text> : null}
                  <ChatChips chats={label.chats} />
                </Block>
              ))}
              {summary.unlabelled.count ? (
                <Block>
                  <Text style={{ ...text(type.callout, colors.textSecondary), ...numeric }}>
                    بلا تصنيف · {reportInteger.format(summary.unlabelled.count)}
                  </Text>
                  {summary.unlabelled.summary ? (
                    <Text selectable style={text(type.footnote, colors.textSecondary)}>{summary.unlabelled.summary}</Text>
                  ) : null}
                </Block>
              ) : null}
            </>
          ) : null}

          {summary.topics.length ? (
            <>
              <RowDivider />
              <Block>
                <Text style={text(type.subheadStrong)}>عمّ تتحدث العميلات</Text>
              </Block>
              {summary.topics.map((topic) => (
                <Block key={topic.title}>
                  <Text style={{ ...text(type.callout), ...numeric }}>
                    {topic.title}
                    {topic.chats.length ? ` · ${reportInteger.format(topic.chats.length)}` : ""}
                  </Text>
                  <Text selectable style={text(type.footnote, colors.textSecondary)}>{topic.summary}</Text>
                  <ChatChips chats={topic.chats} max={4} />
                </Block>
              ))}
            </>
          ) : null}

          {summary.opportunities.length ? (
            <>
              <RowDivider />
              <Block>
                <Text style={text(type.subheadStrong)}>فرص حجز تستحق المتابعة</Text>
              </Block>
              {summary.opportunities.map((item, index) => (
                <Block key={`${item.chat.conversationId}-${index}`}>
                  <Text selectable style={text(type.footnote)}>{item.note}</Text>
                  <ChatChips chats={[item.chat]} />
                </Block>
              ))}
            </>
          ) : null}

          {summary.facts.waitingNow.length ? (
            <>
              <RowDivider />
              <Block>
                <Text style={text(type.subheadStrong)}>ينتظرن ردًا الآن</Text>
                <ChatChips chats={summary.facts.waitingNow} max={8} />
              </Block>
            </>
          ) : null}

          {summary.teamNote ? (
            <>
              <RowDivider />
              <Block>
                <Text style={text(type.subheadStrong)}>أداء الفريق اليوم</Text>
                <Text selectable style={text(type.footnote, colors.textSecondary)}>{summary.teamNote}</Text>
              </Block>
            </>
          ) : null}
        </>
      ) : null}

      {!query.isLoading && !isPending && !history.length && !query.isError ? (
        <Block>
          <Text style={text(type.footnote, colors.textSecondary)}>لا توجد تحليلات بعد.</Text>
        </Block>
      ) : null}

      {earlier.length ? (
        <>
          <RowDivider />
          <Pressable
            testID="daily-summary-history"
            accessibilityRole="button"
            accessibilityState={{ expanded: showHistory }}
            onPress={() => setShowHistory((value) => !value)}
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
          >
            <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md, flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
              <Text style={{ ...text(type.subheadStrong), ...numeric, flex: 1 }}>
                التحليلات السابقة ({reportInteger.format(earlier.length)})
              </Text>
              <IconSymbol name={showHistory ? "chevron.up" : "chevron.down"} size={15} color={colors.textTertiary} />
            </View>
          </Pressable>
          {showHistory
            ? earlier.map((item) => (
                <Pressable
                  key={keyOf(item)}
                  accessibilityRole="button"
                  accessibilityHint="يعرض هذا التحليل"
                  onPress={() => {
                    setSelectedKey(keyOf(item));
                    setShowHistory(false);
                  }}
                  style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
                >
                  <Block>
                    <Text style={{ ...text(type.caption, colors.textSecondary), ...numeric }}>
                      {formatDay(item.summary.day)} · حتى {timeLabel.format(new Date(item.summary.coveredUntil))} ·{" "}
                      {reportInteger.format(item.summary.facts.chats)} محادثة
                    </Text>
                    <Text numberOfLines={2} style={text(type.footnote)}>
                      {item.summary.headline || "تحليل بلا نص (الأرقام فقط)"}
                    </Text>
                  </Block>
                </Pressable>
              ))
            : null}
        </>
      ) : null}
    </ReportGroup>
  );
}
