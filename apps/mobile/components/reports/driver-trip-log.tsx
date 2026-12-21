import { Link } from "expo-router";
import { useState } from "react";
import { Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { numeric, rtlText, spacing, type } from "@/constants/theme";
import {
  driverStepVerdict,
  kmLabel,
  REPORT_LOCALE,
  returnWaitVerdict,
  tapLocationLine,
  type OperationsVisit,
} from "@/lib/operations-report";
import { apiAssetUrl } from "@/lib/api";
import { useTheme } from "@/providers/theme-provider";
import type { DriverStep, ReturnWait, TapLocation } from "@/types/api";

const tripTime = new Intl.DateTimeFormat(REPORT_LOCALE, {
  timeZone: "Asia/Riyadh",
  hour: "numeric",
  minute: "2-digit",
});

/** Width / height of the map pictures the server draws (600×320). */
const MAP_ASPECT = 600 / 320;

/**
 * Where his phone was when he tapped: the distance line, and on request the
 * map picture and the spot in Google Maps.
 */
function TapLocationBlock({ location, placeName }: { location: TapLocation | null | undefined; placeName: string }) {
  const { colors } = useTheme();
  const [showMap, setShowMap] = useState(false);
  const [mapFailed, setMapFailed] = useState(false);
  const line = tapLocationLine(location, placeName);
  if (!line || !location) return null;
  const color = line.tone === "danger" ? colors.danger : line.tone === "success" ? colors.success : colors.textTertiary;
  const fix = location.fix;
  const canShowMap = Boolean(location.mapPath) && !mapFailed;
  const actionStyle = ({ pressed }: { pressed: boolean }) => ({
    minHeight: 44,
    justifyContent: "center" as const,
    opacity: pressed ? 0.6 : 1,
  });
  return (
    <View style={{ gap: spacing.xs }}>
      <Text selectable style={{ ...type.caption, ...numeric, ...rtlText, color }}>
        {line.text}
        {fix && fix.accuracyMetres != null ? ` · دقة ±${Math.round(fix.accuracyMetres)} م` : ""}
      </Text>
      {fix ? (
        <View style={{ flexDirection: "row-reverse", gap: spacing.lg }}>
          {canShowMap ? (
            <Pressable
              onPress={() => setShowMap((value) => !value)}
              accessibilityRole="button"
              accessibilityLabel={showMap ? "إخفاء خريطة مكان الضغط" : "عرض خريطة مكان الضغط"}
              style={actionStyle}
            >
              <Text style={{ ...type.caption, ...rtlText, color: colors.brand }}>
                {showMap ? "إخفاء الخريطة" : "عرض على الخريطة"}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() =>
              void Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${fix.lat},${fix.lng}`)
            }
            accessibilityRole="link"
            accessibilityLabel="فتح مكان السائق وقت الضغط في خرائط Google"
            style={actionStyle}
          >
            <Text style={{ ...type.caption, ...rtlText, color: colors.brand }}>مكانه في خرائط Google</Text>
          </Pressable>
        </View>
      ) : null}
      {showMap && canShowMap && location.mapPath ? (
        <View style={{ gap: 2 }}>
          <Image
            source={{ uri: apiAssetUrl(location.mapPath) }}
            onError={() => setMapFailed(true)}
            accessibilityLabel={`خريطة: مكان السائق وقت الضغط وموقع ${placeName}`}
            style={{ width: "100%", aspectRatio: MAP_ASPECT, borderRadius: 10, backgroundColor: colors.border }}
            resizeMode="cover"
          />
          <Text style={{ ...type.caption, ...rtlText, color: colors.textTertiary }}>
            D مكان السائق وقت الضغط{location.target ? ` · C موقع ${placeName}` : ""}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The driver's arrival at the client against the booking time: when it was,
 * when he tapped it, what that came to, and where he was when he tapped.
 */
function StepLine({
  title,
  dueLabel,
  step,
  placeName,
}: {
  title: string;
  dueLabel: string;
  step: DriverStep;
  placeName: string;
}) {
  const { colors } = useTheme();
  const verdict = driverStepVerdict(step);
  return (
    <View style={{ gap: spacing.xs }}>
      <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ ...type.footnote, ...rtlText, color: colors.text }}>{title}</Text>
          <Text selectable style={{ ...type.caption, ...numeric, ...rtlText, color: colors.textSecondary }}>
            {dueLabel} {tripTime.format(new Date(step.dueAt))}
            {step.at ? ` · ضغط ${tripTime.format(new Date(step.at))}` : " · لم يضغط"}
          </Text>
        </View>
        <Badge label={verdict.label} tone={verdict.tone} />
      </View>
      <TapLocationBlock location={step.location} placeName={placeName} />
    </View>
  );
}

/** From the end of her service to her «لقد ركبت مع السواق» tap. */
function ReturnWaitLine({ wait }: { wait: ReturnWait }) {
  const { colors } = useTheme();
  const verdict = returnWaitVerdict(wait);
  return (
    <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ ...type.footnote, ...rtlText, color: colors.text }}>
          عودة {wait.specialistName ?? "الأخصائية"}
        </Text>
        <Text selectable style={{ ...type.caption, ...numeric, ...rtlText, color: colors.textSecondary }}>
          انتهت الخدمة {tripTime.format(new Date(wait.serviceEndedAt))}
          {wait.pickedUpAt ? ` · ركبت ${tripTime.format(new Date(wait.pickedUpAt))}` : ""}
        </Text>
      </View>
      <Badge label={verdict.label} tone={verdict.tone} />
    </View>
  );
}

function TripRow({ visit }: { visit: OperationsVisit }) {
  const { colors } = useTheme();
  const customer = visit.customerName || visit.customerPhone;
  const steps = visit.driverSteps;
  const row = (
    <View style={{ paddingVertical: spacing.md, gap: spacing.sm }}>
      <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.sm }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text selectable numberOfLines={1} style={{ ...type.bodyStrong, ...rtlText, color: colors.text }}>
            {customer}
          </Text>
          <Text selectable style={{ ...type.caption, ...numeric, ...rtlText, color: colors.brand }}>
            موعد العميلة {tripTime.format(new Date(visit.arrivalAt))}
            {visit.driverLeg === "return" ? " · مشوار عودة" : ""}
            {visit.tripKm != null ? ` · ${kmLabel(visit.tripKm)}` : " · بلا كيلو"}
          </Text>
        </View>
        <Badge
          label={visit.completed ? "مكتمل" : "لم يكتمل"}
          tone={visit.completed ? "success" : "neutral"}
          icon={visit.completed ? "checkmark.circle" : "clock"}
        />
      </View>
      {steps ? (
        <>
          <StepLine title="وصل للعميلة" dueLabel="وقت الحجز" step={steps.client} placeName="العميلة" />
        </>
      ) : null}
      {visit.returnWaits.map((wait) => <ReturnWaitLine key={wait.specialistId} wait={wait} />)}
    </View>
  );
  if (!visit.orderId) return row;
  return (
    <Link href={{ pathname: "/reports/order/[id]", params: { id: visit.orderId } }} asChild>
      <Pressable
        testID={`driver-trip-${visit.orderId}`}
        accessibilityRole="button"
        accessibilityLabel={`فتح تفاصيل مشوار ${customer}`}
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
      >
        {row}
      </Pressable>
    </Link>
  );
}

/**
 * A driver's trips for one day as a plain log: which he had, which he
 * finished, and whether he reached the client at the booking time.
 */
export function DriverTripLog({ visits }: { visits: OperationsVisit[] }) {
  const { colors } = useTheme();
  return (
    <Card padded={false} style={{ paddingHorizontal: spacing.lg }}>
      {visits.map((visit, index) => (
        <View key={visit.key}>
          {index ? (
            <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />
          ) : null}
          <TripRow visit={visit} />
        </View>
      ))}
    </Card>
  );
}
