import { Image } from "expo-image";
import { Redirect } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, ScrollView, Text, useWindowDimensions, View } from "react-native";

import { PrimaryButton } from "@/components/primary-button";
import { ErrorState, LoadingScreen } from "@/components/screen-state";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { rtlText, spacing, type } from "@/constants/theme";
import {
  useBootstrap,
  useRefreshWhatsappQr,
  useWhatsappConnectionState,
} from "@/lib/queries";
import { useTheme } from "@/providers/theme-provider";
import type { WhatsAppEngineState, WhatsAppLinkedSender } from "@/types/api";

const ACTIVE_QR_STATES = new Set(["awaiting_qr", "authenticated", "initializing", "unknown"]);
const FALLBACK_QR_AGE_MS = 45_000;

export default function ConnectScreen() {
  const { colors } = useTheme();
  const bootstrap = useBootstrap();
  const isAdmin = bootstrap.data?.session.role === "admin";
  const connection = useWhatsappConnectionState(isAdmin);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  if (bootstrap.isLoading) return <LoadingScreen />;
  if (bootstrap.isError || !bootstrap.data) {
    return (
      <ErrorState
        title="تعذّر فتح إعدادات واتساب"
        message={bootstrap.error?.message ?? "تعذّر التحقق من صلاحية الحساب"}
        onRetry={() => void bootstrap.refetch()}
      />
    );
  }
  if (!isAdmin) return <Redirect href="/account" />;
  if (connection.isLoading) return <LoadingScreen label="جارٍ فحص أرقام واتساب…" />;
  if (connection.isError || !connection.data) {
    return (
      <ErrorState
        title="تعذّر تحميل أرقام واتساب"
        message={connection.error?.message ?? "تحققي من الاتصال ثم حاولي مرة أخرى"}
        onRetry={() => void connection.refetch()}
      />
    );
  }

  const data = connection.data;
  const openWaInbox = data.inboxProvider === "openwa";

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        width: "100%",
        maxWidth: 720,
        alignSelf: "center",
        padding: spacing.lg,
        paddingBottom: spacing["5xl"],
        gap: spacing.xl,
      }}
    >
      <Card variant="raised">
        <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: spacing.md }}>
          <View
            style={{
              width: 48,
              height: 48,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: 24,
              backgroundColor: colors.brandSoft,
            }}
          >
            <IconSymbol name="qrcode" color={colors.onBrandSoft} size={26} />
          </View>
          <View style={{ flex: 1, gap: spacing.xs }}>
            <Text style={{ ...type.title3, color: colors.text, ...rtlText }}>ربط واتساب عبر QR</Text>
            <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>
              افتحي واتساب على الهاتف، ثم امسحي الرمز الظاهر هنا. تتحدث الحالة تلقائيًا بعد الربط.
            </Text>
          </View>
        </View>
      </Card>

      <Card>
        <View style={{ flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
          <Text style={{ ...type.headline, color: colors.text, ...rtlText }}>رقم واتساب للأعمال</Text>
          <Badge
            label={data.twilio.configured ? "مُهيّأ" : "غير مُهيّأ"}
            tone={data.twilio.configured ? "success" : "warning"}
            icon={data.twilio.configured ? "checkmark.circle" : "exclamationmark.triangle"}
          />
        </View>
        <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>
          هذا الرقم مسجّل لدى واتساب مباشرة ولا يحتاج مسح رمز QR
          {data.twilio.number ? ` — ${data.twilio.number}` : ""}.
        </Text>
      </Card>

      <LinkedNumberCard
        title={openWaInbox ? "رقم المحادثات والطلبات" : "رقم التنبيهات الداخلية"}
        description={
          openWaInbox
            ? "يُستخدم للمحادثات والردود وتنبيهات الطلبات للسائق والأخصائية."
            : "يُستخدم لتنبيهات الطلبات الداخلية للسائق والأخصائية."
        }
        engine={data.openwa}
        engineId={null}
        now={now}
      />

      {data.linkedSenders.map((sender) => (
        <LinkedSenderCard key={sender.id} sender={sender} now={now} />
      ))}
    </ScrollView>
  );
}

function LinkedSenderCard({ sender, now }: { sender: WhatsAppLinkedSender; now: number }) {
  return (
    <LinkedNumberCard
      title={`${sender.label}${sender.phone ? ` — ${sender.phone}` : ""}`}
      description={
        sender.enabled
          ? "رقم إضافي للرد على العميلات، ويظهر ضمن أرقام الإرسال في المحادثة."
          : "اربطي الرقم أولًا ليصبح متاحًا ضمن أرقام الإرسال في المحادثة."
      }
      engine={sender.engine}
      engineId={sender.id}
      now={now}
    />
  );
}

function LinkedNumberCard({
  title,
  description,
  engine,
  engineId,
  now,
}: {
  title: string;
  description: string;
  engine: WhatsAppEngineState;
  engineId: string | null;
  now: number;
}) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const refresh = useRefreshWhatsappQr();
  const maxAge = engine.qrMaxAgeMs ?? FALLBACK_QR_AGE_MS;
  const secondsLeft = engine.qrUpdatedAt
    ? Math.max(0, Math.ceil((engine.qrUpdatedAt + maxAge - now) / 1_000))
    : null;
  const expired = secondsLeft === 0;
  const qrSize = Math.min(264, Math.max(200, width - spacing["5xl"] * 2));
  const hasActiveQr = Boolean(engine.qrDataUrl && ACTIVE_QR_STATES.has(engine.state));

  return (
    <Card variant="raised">
      <View style={{ gap: spacing.xs }}>
        <Text style={{ ...type.headline, color: colors.text, ...rtlText }}>{title}</Text>
        <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>{description}</Text>
      </View>

      {!engine.configured ? (
        <StatusPanel
          tone="warning"
          icon="exclamationmark.triangle"
          text="خدمة OpenWA لهذا الرقم غير مُهيّأة في إعدادات الخادم."
        />
      ) : engine.state === "ready" ? (
        <>
          <StatusPanel
            tone="success"
            icon="checkmark.circle"
            text={`متصل${engine.number ? ` كـ +${engine.number}` : ""} — الرسائل تعمل الآن.`}
          />
          <PrimaryButton
            label="ربط رقم آخر"
            loadingLabel="جارٍ إنشاء رمز جديد…"
            loading={refresh.isPending}
            variant="outline"
            icon="arrow.clockwise"
            onPress={() => refresh.mutate(engineId)}
          />
        </>
      ) : engine.state === "unreachable" ? (
        <StatusPanel
          tone="danger"
          icon="exclamationmark.circle"
          text="تعذّر الوصول لخدمة OpenWA. تحققي أن الخدمة تعمل على الخادم."
        />
      ) : hasActiveQr && engine.qrDataUrl ? (
        <View style={{ alignItems: "center", gap: spacing.lg }}>
          <View
            accessibilityLabel={expired ? "انتهت صلاحية رمز ربط واتساب" : "رمز ربط واتساب QR"}
            style={{
              padding: spacing.md,
              borderRadius: 20,
              borderWidth: 1,
              borderColor: expired ? colors.warning : colors.borderStrong,
              backgroundColor: "#FFFFFF",
            }}
          >
            <Image
              source={{ uri: engine.qrDataUrl }}
              alt="رمز QR لربط واتساب"
              contentFit="contain"
              style={{ width: qrSize, height: qrSize, opacity: expired ? 0.18 : 1 }}
            />
            {expired ? (
              <View
                style={{
                  position: "absolute",
                  inset: 0,
                  alignItems: "center",
                  justifyContent: "center",
                  gap: spacing.sm,
                }}
              >
                <IconSymbol name="exclamationmark.triangle" color={colors.warning} size={28} />
                <Text style={{ ...type.bodyStrong, color: colors.text, ...rtlText }}>
                  انتهت صلاحية الرمز
                </Text>
              </View>
            ) : null}
          </View>

          {secondsLeft !== null && !expired ? (
            <Text
              accessibilityLiveRegion="polite"
              style={{
                ...type.subhead,
                color: secondsLeft <= 10 ? colors.danger : colors.textSecondary,
                fontVariant: ["tabular-nums"],
                ...rtlText,
              }}
            >
              صالح لمدة {secondsLeft} ثانية
            </Text>
          ) : null}

          <View style={{ width: "100%" }}>
            <PrimaryButton
              label={expired ? "إنشاء رمز QR جديد" : "تحديث رمز QR"}
              loadingLabel="جارٍ إنشاء رمز جديد…"
              loading={refresh.isPending}
              variant={expired ? "filled" : "outline"}
              icon="arrow.clockwise"
              onPress={() => refresh.mutate(engineId)}
            />
          </View>

          <View style={{ width: "100%", gap: spacing.sm }}>
            <Text style={{ ...type.subheadStrong, color: colors.text, ...rtlText }}>طريقة الربط</Text>
            <Instruction number="١" text="افتحي واتساب على الهاتف المرتبط بالرقم." />
            <Instruction number="٢" text="اختاري الإعدادات ← الأجهزة المرتبطة ← ربط جهاز." />
            <Instruction number="٣" text="وجّهي كاميرا الهاتف إلى رمز QR أعلاه." />
          </View>
        </View>
      ) : (
        <View style={{ gap: spacing.md }}>
          <View style={{ alignItems: "center", gap: spacing.sm, paddingVertical: spacing.sm }}>
            <ActivityIndicator color={colors.brand} />
            <Text style={{ ...type.footnote, color: colors.textSecondary, ...rtlText }}>
              جارٍ انتظار رمز الربط من OpenWA…
            </Text>
          </View>
          <PrimaryButton
            label="إنشاء رمز QR جديد"
            loadingLabel="جارٍ إنشاء رمز جديد…"
            loading={refresh.isPending}
            variant="outline"
            icon="arrow.clockwise"
            onPress={() => refresh.mutate(engineId)}
          />
        </View>
      )}

      {refresh.isError ? (
        <Text accessibilityLiveRegion="polite" style={{ ...type.footnote, color: colors.danger, ...rtlText }}>
          {refresh.error?.message ?? "تعذّر إنشاء رمز QR جديد"}
        </Text>
      ) : null}
    </Card>
  );
}

function StatusPanel({
  tone,
  icon,
  text,
}: {
  tone: "success" | "warning" | "danger";
  icon: "checkmark.circle" | "exclamationmark.triangle" | "exclamationmark.circle";
  text: string;
}) {
  const { colors } = useTheme();
  const palette = {
    success: { bg: colors.successSoft, fg: colors.onSuccessSoft },
    warning: { bg: colors.warningSoft, fg: colors.onWarningSoft },
    danger: { bg: colors.dangerSoft, fg: colors.onDangerSoft },
  }[tone];
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: "row-reverse",
        alignItems: "flex-start",
        gap: spacing.sm,
        padding: spacing.md,
        borderRadius: 16,
        backgroundColor: palette.bg,
      }}
    >
      <IconSymbol name={icon} color={palette.fg} size={20} />
      <Text style={{ ...type.footnote, flex: 1, color: palette.fg, ...rtlText }}>{text}</Text>
    </View>
  );
}

function Instruction({ number, text }: { number: string; text: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: "row-reverse", alignItems: "flex-start", gap: spacing.sm }}>
      <View
        style={{
          width: 24,
          height: 24,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 12,
          backgroundColor: colors.brandSoft,
        }}
      >
        <Text style={{ ...type.caption, color: colors.onBrandSoft }}>{number}</Text>
      </View>
      <Text style={{ ...type.footnote, flex: 1, color: colors.textSecondary, ...rtlText }}>{text}</Text>
    </View>
  );
}
