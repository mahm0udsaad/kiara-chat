import DateTimePicker, { type DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { Link, Redirect } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";

import { PrimaryButton } from "@/components/primary-button";
import { WebDateTimeInputOverlay } from "@/components/web-date-time-input-overlay";
import { CustomerServiceTeam } from "@/components/reports/customer-service-team";
import { DailySummaryCard } from "@/components/reports/daily-summary-card";
import { OrdersSummary } from "@/components/reports/orders-summary";
import {
  ReportMetricCard,
  ReportMetricGrid,
  ReportSectionHeader,
} from "@/components/reports/report-metric-card";
import {
  createReportDateSelection,
  ReportDateRangeFilter,
} from "@/components/reports/report-date-range-filter";
import { ErrorState } from "@/components/screen-state";
import { Card } from "@/components/ui/card";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { Segmented, type SegmentOption } from "@/components/ui/segmented";
import { hitSize, numeric, radius, rtlText, spacing, type } from "@/constants/theme";
import { addDays, dayKeyFromToday, dayKeyOf } from "@/lib/calendar";
import {
  delayLabel,
  kmLabel,
  REPORT_LOCALE,
  reportDecimal,
  reportInteger,
} from "@/lib/operations-report";
import { useBootstrap, useCustomerServiceReport, useOperationsReport, useOrdersReport } from "@/lib/queries";
import { useTheme } from "@/providers/theme-provider";
import type { OperationsPerson, OperationsRole } from "@/types/api";

type ReportTeam = OperationsRole | "customer-service" | "orders";

const roleOptions: SegmentOption<ReportTeam>[] = [
  { value: "orders", label: "الطلبات" },
  { value: "customer-service", label: "خدمة العملاء" },
  { value: "specialist", label: "الأخصائيات" },
  { value: "driver", label: "السائقون" },
];
type PickerField = "from" | "to" | "startTime" | "endTime";
const dateLabel = new Intl.DateTimeFormat(REPORT_LOCALE, { day: "numeric", month: "short", year: "numeric" });
const timeLabel = new Intl.DateTimeFormat(REPORT_LOCALE, { hour: "numeric", minute: "2-digit" });

function dayToDate(day: string) {
  return new Date(`${day}T12:00:00+03:00`);
}

function timeToDate(time: string) {
  return new Date(`2026-01-01T${time}:00+03:00`);
}

function pickerValue(field: PickerField, values: Record<PickerField, string>) {
  return field === "from" || field === "to" ? dayToDate(values[field]) : timeToDate(values[field]);
}

function FilterButton({
  testID,
  label,
  value,
  onPress,
  webInput,
}: {
  testID: string;
  label: string;
  value: string;
  onPress: () => void;
  webInput: { type: "date" | "time"; value: string; onChange: (value: string) => void };
}) {
  const { colors } = useTheme();
  const baseStyle = {
    flex: 1,
    minWidth: 140,
    minHeight: hitSize.comfortable,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  } as const;
  const content = (
    <>
      <Text style={{ ...type.caption, ...rtlText, color: colors.textTertiary }}>{label}</Text>
      <Text style={{ ...type.subheadStrong, ...numeric, ...rtlText, color: colors.text }}>{value}</Text>
      <WebDateTimeInputOverlay
        type={webInput.type}
        value={webInput.value}
        accessibilityLabel={`${label}، ${value}`}
        testID={`${testID}-input`}
        onChange={webInput.onChange}
      />
    </>
  );

  if (Platform.OS === "web") {
    return <View testID={testID} style={baseStyle}>{content}</View>;
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${label}، ${value}`}
      onPress={onPress}
      style={({ pressed }) => ({ ...baseStyle, opacity: pressed ? 0.65 : 1 })}
    >
      {content}
    </Pressable>
  );
}

export default function ReportsScreen() {
  const { colors } = useTheme();
  const bootstrap = useBootstrap();
  const today = dayKeyFromToday(0);
  // Hanan opens reports to find operational exceptions first; people metrics
  // remain one tap away, but the owner dashboard starts with orders.
  const [role, setRole] = useState<ReportTeam>("orders");
  const [summaryRange, setSummaryRange] = useState(() => createReportDateSelection("today", today));
  const [draft, setDraft] = useState({ from: today, to: addDays(today, 6), startTime: "00:00", endTime: "23:59" });
  const [applied, setApplied] = useState(draft);
  const [picker, setPicker] = useState<PickerField | null>(null);
  const canViewReports = bootstrap.data?.capabilities.canViewReports === true;
  const operationsReport = useOperationsReport(
    applied.from,
    applied.to,
    applied.startTime,
    applied.endTime,
    canViewReports && role !== "customer-service",
  );
  const customerServiceReport = useCustomerServiceReport(
    summaryRange.from,
    summaryRange.to,
    "00:00",
    "23:59",
    canViewReports && role === "customer-service",
  );
  const ordersReport = useOrdersReport(
    summaryRange.from,
    summaryRange.to,
    canViewReports && role === "orders",
  );
  const activeReport = role === "customer-service"
    ? customerServiceReport
    : role === "orders"
      ? ordersReport
      : operationsReport;

  if (bootstrap.isSuccess && !bootstrap.data.capabilities.canViewReports) return <Redirect href="/inbox" />;
  // A failed refresh behind a saved copy keeps the copy on screen.
  if (activeReport.isError && !activeReport.data) {
    return <ErrorState title="تعذّر تحميل التقرير" message={activeReport.error.message} onRetry={() => void activeReport.refetch()} />;
  }

  const operationsRole: OperationsRole = role === "driver" ? "driver" : "specialist";
  const people = operationsReport.data?.people[operationsRole] ?? [];
  const totals = people.reduce(
      (value, person) => ({
        assigned: value.assigned + person.assignedCount,
        completed: value.completed + person.completedCount,
        minutes: value.minutes + person.scheduledMinutes,
        timed: value.timed + (person.serviceTiming?.timed ?? 0),
        onTime: value.onTime + (person.serviceTiming?.onTime ?? 0),
        lateEnd: value.lateEnd + (person.serviceTiming?.late ?? 0),
        early: value.early + (person.serviceTiming?.early ?? 0),
        unreliable: value.unreliable + (person.serviceTiming?.unreliable ?? 0),
        trips: value.trips + (person.lateness?.trips ?? 0),
        lateTrips: value.lateTrips + (person.lateness?.client.late ?? 0),
        onTimeTrips: value.onTimeTrips + (person.lateness?.client.onTime ?? 0),
        missingTrips: value.missingTrips + (person.lateness?.client.missing ?? 0),
      }),
      {
        assigned: 0, completed: 0, minutes: 0,
        timed: 0, onTime: 0, lateEnd: 0, early: 0, unreliable: 0,
        trips: 0, lateTrips: 0, onTimeTrips: 0, missingTrips: 0,
      },
  );
  const toleranceMinutes = operationsReport.data?.serviceToleranceMinutes ?? 0;

  const values: Record<PickerField, string> = draft;
  function updateDraftValue(field: PickerField, value: string) {
    setPicker(null);
    if (field === "from" || field === "to") {
      setDraft((current) =>
        field === "from"
          ? {
              ...current,
              from: value,
              to: current.to < value ? value : current.to > addDays(value, 30) ? addDays(value, 30) : current.to,
            }
          : {
              ...current,
              to: value,
              from: current.from > value ? value : current.from < addDays(value, -30) ? addDays(value, -30) : current.from,
            },
      );
      return;
    }
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function onPickerChange(event: DateTimePickerEvent, value?: Date) {
    if (event.type === "dismissed" || !value || !picker) return;
    if (picker === "from" || picker === "to") {
      // Riyadh day, not UTC: toISOString() read a late-evening pick as the
      // day before. The other end follows so the range never passes the
      // server's 31-day limit — a longer one failed on every retry, and the
      // error screen hid the filter needed to fix it.
      updateDraftValue(picker, dayKeyOf(value));
    } else {
      const time = `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
      updateDraftValue(picker, time);
    }
  }

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={<RefreshControl refreshing={activeReport.isRefetching} onRefresh={() => void activeReport.refetch()} tintColor={colors.brand} />}
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing["5xl"], gap: spacing.lg }}
    >
      <Segmented
        options={roleOptions}
        value={role}
        onChange={setRole}
        accessibilityLabel="اختيار فريق التقرير"
        testIDPrefix="reports-role"
        layout="scroll"
      />

      {role === "customer-service" || role === "orders" ? (
        <Card>
          <View style={{ gap: spacing.xs }}>
            <Text style={{ ...type.headline, ...rtlText, color: colors.text }}>
              {role === "orders" ? "صحة الطلبات والمشاكل" : "تقرير خدمة العملاء"}
            </Text>
            <Text style={{ ...type.footnote, ...rtlText, color: colors.textSecondary }}>
              {role === "orders"
                ? "ابدئي بالطلبات المتأخرة، تجاوز وقت الخدمة، وتكاليف المشاوير الناقصة."
                : "العميلات والحجز، المحادثات المنتهية، الرسائل وتكلفة واتساب للفترة المختارة."}
            </Text>
          </View>
          <ReportDateRangeFilter
            value={summaryRange}
            onChange={setSummaryRange}
            accessibilityLabel={role === "orders" ? "فترة تقرير الطلبات" : "فترة تقرير خدمة العملاء"}
            testIDPrefix={`${role}-period`}
          />
        </Card>
      ) : (
      <Card>
        <View style={{ gap: spacing.xs }}>
          <Text style={{ ...type.headline, ...rtlText, color: colors.text }}>نطاق التقرير</Text>
          <Text style={{ ...type.footnote, ...rtlText, color: colors.textSecondary }}>التوقيت حسب مدينة الرياض، والحد الأقصى 31 يوماً.</Text>
        </View>
        <View style={{ flexDirection: "row-reverse", flexWrap: "wrap", gap: spacing.sm }}>
          <FilterButton testID="reports-from-date" label="من تاريخ" value={dateLabel.format(dayToDate(draft.from))} onPress={() => setPicker("from")} webInput={{ type: "date", value: draft.from, onChange: (value) => updateDraftValue("from", value) }} />
          <FilterButton testID="reports-to-date" label="إلى تاريخ" value={dateLabel.format(dayToDate(draft.to))} onPress={() => setPicker("to")} webInput={{ type: "date", value: draft.to, onChange: (value) => updateDraftValue("to", value) }} />
          <FilterButton testID="reports-start-time" label="من الساعة" value={timeLabel.format(timeToDate(draft.startTime))} onPress={() => setPicker("startTime")} webInput={{ type: "time", value: draft.startTime, onChange: (value) => updateDraftValue("startTime", value) }} />
          <FilterButton testID="reports-end-time" label="إلى الساعة" value={timeLabel.format(timeToDate(draft.endTime))} onPress={() => setPicker("endTime")} webInput={{ type: "time", value: draft.endTime, onChange: (value) => updateDraftValue("endTime", value) }} />
        </View>
        <PrimaryButton
          testID="reports-apply-filters"
          label="تطبيق الفلاتر"
          icon="slider.horizontal.3"
          disabled={draft.to < draft.from || draft.endTime <= draft.startTime}
          onPress={() => setApplied(draft)}
        />
      </Card>
      )}

      {role !== "customer-service" && role !== "orders" && picker ? (
        <DateTimePicker
          testID="reports-date-time-picker"
          value={pickerValue(picker, values)}
          mode={picker === "from" || picker === "to" ? "date" : "time"}
          locale="en_US"
          minuteInterval={15}
          onChange={onPickerChange}
        />
      ) : null}

      {activeReport.isLoading ? <ActivityIndicator size="large" color={colors.brand} /> : null}
      {role === "customer-service" && customerServiceReport.data && customerServiceReport.isFetching ? (
        <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
          <ActivityIndicator size="small" color={colors.brand} />
          <Text style={{ ...type.footnote, ...rtlText, color: colors.textSecondary }}>
            يُعرض آخر تقرير محفوظ — جارٍ التحديث…
          </Text>
        </View>
      ) : null}
      {role === "customer-service" && customerServiceReport.data && customerServiceReport.isError && !customerServiceReport.isFetching ? (
        <Text style={{ ...type.footnote, ...rtlText, color: colors.danger }}>
          تعذّر تحديث التقرير — المعروض آخر نسخة محفوظة. اسحبي للأسفل للمحاولة مجدداً.
        </Text>
      ) : null}

      {role === "customer-service" ? <DailySummaryCard /> : null}

      {role === "customer-service" && customerServiceReport.data ? (
        <CustomerServiceTeam report={customerServiceReport.data} />
      ) : role === "orders" && ordersReport.data ? (
        <OrdersSummary report={ordersReport.data} />
      ) : operationsReport.data && (role === "specialist" || role === "driver") ? (
        <>
          <View style={{ gap: spacing.md }}>
            <ReportSectionHeader title="ملخص الفريق" description="إجمالي العمل ضمن النطاق المختار." />
            <ReportMetricGrid>
              <ReportMetricCard icon="person.2" label="مسند" value={reportInteger.format(totals.assigned)} />
              <ReportMetricCard tone="success" icon="checkmark.circle" label="مكتمل" value={reportInteger.format(totals.completed)} />
              <ReportMetricCard icon="clock" label="ساعات" value={reportDecimal.format(totals.minutes / 60)} />
            </ReportMetricGrid>
          </View>

          {role === "specialist" && operationsReport.data.serviceToleranceMinutes != null ? (
            <View style={{ gap: spacing.md }}>
              <ReportSectionHeader
                title="إنهاء الخدمة في وقتها"
                description={`الانتهاء المتوقع = وقت الحجز + مجموع مدد الخدمات المحجوزة، ويُقارن بضغط الأخصائية «إنهاء الخدمة». ${toleranceMinutes ? `يُعد في الوقت ما كان ضمن ${reportInteger.format(toleranceMinutes)} دقيقة قبله أو بعده.` : "بالدقيقة: الإنهاء بعده ولو بدقيقة تأخير، وقبله بدقيقة إنهاء مبكر."}`}
              />
              <ReportMetricGrid>
                <ReportMetricCard tone="success" icon="checkmark.circle" label="في الوقت المتوقع" value={totals.onTime} />
                <ReportMetricCard tone={totals.lateEnd ? "danger" : "neutral"} icon="exclamationmark.circle" label="أنهت متأخرة" value={totals.lateEnd} />
                <ReportMetricCard tone={totals.early ? "warning" : "neutral"} icon="clock" label="أنهت مبكرة" value={totals.early} />
                <ReportMetricCard icon="info.circle" label="ضُغط الإنهاء بعد ساعات" value={totals.unreliable} />
              </ReportMetricGrid>
              <Text selectable style={{ ...type.footnote, ...numeric, ...rtlText, color: colors.textSecondary }}>
                {totals.timed
                  ? `${reportInteger.format(totals.timed)} زيارة ضُغط فيها «إنهاء الخدمة» من ${reportInteger.format(totals.assigned)}.`
                  : "لم يُضغط «إنهاء الخدمة» في أي زيارة خلال الفترة المختارة."}
              </Text>
            </View>
          ) : null}

          {role === "driver" ? (
            <View style={{ gap: spacing.md }}>
              <ReportSectionHeader
                title="الوصول للعميلة في وقت الحجز"
                description="يُحسب التأخير من وقت الحجز تماماً: وصول السائق للعميلة بعده ولو بدقيقة تأخير."
              />
              <ReportMetricGrid>
                <ReportMetricCard tone="success" icon="checkmark.circle" label="وصل في الوقت" value={totals.onTimeTrips} />
                <ReportMetricCard tone={totals.lateTrips ? "danger" : "neutral"} icon="exclamationmark.circle" label="وصل متأخراً" value={totals.lateTrips} />
                <ReportMetricCard tone={totals.missingTrips ? "warning" : "neutral"} icon="info.circle" label="لم يضغط الوصول" value={totals.missingTrips} />
              </ReportMetricGrid>
            </View>
          ) : null}

          <Card padded={false}>
            <View
              style={{
                marginHorizontal: spacing.lg,
                paddingVertical: spacing.lg,
                gap: spacing.xs,
              }}
            >
              <Text style={{ ...type.headline, ...rtlText, color: colors.text }}>الفريق</Text>
              <Text style={{ ...type.footnote, ...rtlText, color: colors.textSecondary }}>{role === "driver"
                  ? "اضغطي على الاسم لعرض مشاوير السائق، ما اكتمل منها وأين تأخر."
                  : "اضغطي على الاسم لعرض الأداء والحجوزات مجمّعة حسب زيارة العميلة."}</Text>
            </View>
            {people.map((person: OperationsPerson, index) => {
              return (
                <View key={person.id}>
                  {index ? (
                    <View
                      style={{
                        height: StyleSheet.hairlineWidth,
                        marginHorizontal: spacing.lg,
                        backgroundColor: colors.border,
                      }}
                    />
                  ) : null}
                  <Link
                    href={{
                      pathname: "/reports/[role]/[personId]",
                      params: {
                        role: operationsRole,
                        personId: person.id,
                        name: person.name,
                        from: applied.from,
                        to: applied.to,
                        startTime: applied.startTime,
                        endTime: applied.endTime,
                      },
                    }}
                    asChild
                  >
                    <Pressable
                      testID={`reports-person-${person.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`تفاصيل أداء ${person.name}`}
                      accessibilityHint="يفتح تقرير الموظف الأسبوعي والشهري"
                      style={({ pressed }) => ({
                        backgroundColor: colors.surface,
                        opacity: pressed ? 0.65 : 1,
                      })}
                    >
                      <View
                        style={{
                          minHeight: hitSize.control,
                          marginHorizontal: spacing.lg,
                          paddingVertical: spacing.md,
                          justifyContent: "center",
                        }}
                      >
                        <View style={{ marginLeft: hitSize.min + spacing.sm, gap: spacing.xs }}>
                          <Text selectable style={{ ...type.bodyStrong, ...rtlText, color: colors.text }}>{person.name}</Text>
                          <Text selectable style={{ ...type.footnote, ...numeric, ...rtlText, color: colors.textSecondary }}>
                            {reportInteger.format(person.assignedCount)} مسند · {reportInteger.format(person.completedCount)} مكتمل · {reportDecimal.format(person.scheduledMinutes / 60)} ساعة
                            {person.distance ? ` · ${kmLabel(person.distance.km)}` : ""}
                          </Text>
                          {person.lateness?.trips ? (
                            <Text
                              selectable
                              style={{
                                ...type.footnote,
                                ...numeric,
                                ...rtlText,
                                color: person.lateness.client.late ? colors.danger : colors.success,
                              }}
                            >
                              وصل متأخراً للعميلة {reportInteger.format(person.lateness.client.late)} من {reportInteger.format(person.lateness.client.late + person.lateness.client.onTime)}
                              {person.lateness.client.medianLateMinutes != null ? ` · التأخير المعتاد ${delayLabel(person.lateness.client.medianLateMinutes)}` : ""}
                            </Text>
                          ) : null}
                          {person.returnWait?.recorded ? (
                            <Text
                              selectable
                              style={{
                                ...type.footnote,
                                ...numeric,
                                ...rtlText,
                                color: person.returnWait.late ? colors.danger : colors.textSecondary,
                              }}
                            >
                              {person.returnWait.late !== null
                                ? `تأخر في العودة ${reportInteger.format(person.returnWait.late)} من ${reportInteger.format(person.returnWait.recorded)} · `
                                : ""}
                              انتظار العودة المعتاد {delayLabel(person.returnWait.medianWaitMinutes ?? 0)}
                            </Text>
                          ) : null}
                          {person.serviceTiming?.timed ? (
                            <Text
                              selectable
                              style={{
                                ...type.footnote,
                                ...numeric,
                                ...rtlText,
                                color: person.serviceTiming.late
                                  ? colors.danger
                                  : person.serviceTiming.early
                                    ? colors.warning
                                    : colors.success,
                              }}
                            >
                              إنهاء الخدمة: {reportInteger.format(person.serviceTiming.onTime)} في الوقت · {reportInteger.format(person.serviceTiming.late)} متأخرة · {reportInteger.format(person.serviceTiming.early)} مبكرة
                              {person.serviceTiming.unreliable ? ` · ${reportInteger.format(person.serviceTiming.unreliable)} ضُغط بعد ساعات` : ""}
                            </Text>
                          ) : null}
                        </View>
                        <View
                          pointerEvents="none"
                          style={{
                            position: "absolute",
                            left: spacing.none,
                            top: spacing.none,
                            bottom: spacing.none,
                            width: hitSize.min,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <IconSymbol name="chevron.left" size={20} color={colors.textTertiary} />
                        </View>
                      </View>
                    </Pressable>
                  </Link>
                </View>
              );
            })}
          </Card>
        </>
      ) : null}
    </ScrollView>
  );
}
