import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import { labelColor } from "@/components/conversation-actions-button";
import { PrimaryButton } from "@/components/primary-button";
import { ReportGroup, RowDivider } from "@/components/reports/report-rows";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { numeric, radius, rtlText, spacing, type } from "@/constants/theme";
import { dayKeyFromToday } from "@/lib/calendar";
import { relativeTimeLabel } from "@/lib/format";
import { REPORT_LOCALE, reportInteger } from "@/lib/operations-report";
import { useDailySummary, useGenerateDailySummary } from "@/lib/queries";
import { useTheme } from "@/providers/theme-provider";
import type { DailySummaryChat } from "@/types/api";

const timeLabel = new Intl.DateTimeFormat(REPORT_LOCALE, { timeZone: "Asia/Riyadh", hour: "numeric", minute: "2-digit" });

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

/**
 * The AI read of today's chats and their labels. Opens on the latest saved
 * summary; the first visit of the day writes one without being asked.
 */
export function DailySummaryCard() {
  const { colors } = useTheme();
  const day = dayKeyFromToday(0);
  const query = useDailySummary(day);
  const generate = useGenerateDailySummary(day);
  const autoRan = useRef<string | null>(null);

  const saved = query.data?.saved ?? null;
  const { mutate, isPending } = generate;
  useEffect(() => {
    if (query.isSuccess && !query.data?.saved && autoRan.current !== day && !isPending) {
      autoRan.current = day;
      mutate();
    }
  }, [day, query.isSuccess, query.data, isPending, mutate]);

  const summary = saved?.summary ?? null;
  const severity = {
    high: { label: "عاجل", color: colors.danger },
    medium: { label: "مهم", color: colors.warning },
    low: { label: "للمتابعة", color: colors.textSecondary },
  } as const;
  const text = (style: object, color = colors.text) => ({ ...style, ...rtlText, color });

  return (
    <ReportGroup
      title="ملخص محادثات اليوم"
      description={
        saved
          ? `بالذكاء الاصطناعي · حتى ${timeLabel.format(new Date(saved.summary.coveredUntil))} · كُتب ${relativeTimeLabel(saved.createdAt)}`
          : "بالذكاء الاصطناعي: يقرأ محادثات اليوم وتصنيفاتها ويخبرك بما يحدث."
      }
      accessory={<IconSymbol name="sparkles" size={18} color={colors.brand} />}
      footer={
        <PrimaryButton
          testID="daily-summary-refresh"
          label={saved ? "تحديث الملخص" : "لخّصي محادثات اليوم"}
          loading={isPending}
          loadingLabel="جارٍ قراءة المحادثات…"
          variant="tinted"
          onPress={() => generate.mutate()}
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
          <Text style={text(type.footnote, colors.brand)}>جارٍ قراءة محادثات اليوم… قد يستغرق ذلك حتى دقيقة.</Text>
        </Block>
      ) : null}
      {generate.isError || query.isError ? (
        <Block>
          <Text style={text(type.footnote, colors.danger)}>
            {(generate.error ?? query.error)?.message || "تعذّر تحميل الملخص"}
          </Text>
        </Block>
      ) : null}

      {summary ? (
        <>
          {summary.aiUnavailable ? (
            <Block>
              <Text style={text(type.footnote, colors.warning)}>
                لم يكتمل تحليل الذكاء الاصطناعي هذه المرة؛ الأرقام صحيحة. جرّبي التحديث بعد قليل.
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
    </ReportGroup>
  );
}
