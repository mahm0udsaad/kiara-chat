import { Redirect, Tabs } from "expo-router";
import { type ColorValue, useWindowDimensions, View } from "react-native";

import { IconSymbol, type IconName } from "@/components/ui/icon-symbol";
import { PrimaryButton } from "@/components/primary-button";
import { EmptyState, ErrorState, LoadingScreen } from "@/components/screen-state";
import { hitSize, radius, spacing, type } from "@/constants/theme";
import { useEmployeePresence } from "@/lib/employee-presence";
import { useBootstrap, useNewConversationCount } from "@/lib/queries";
import { useAuth } from "@/providers/auth-provider";
import { useTheme } from "@/providers/theme-provider";

const customerServiceRoles = new Set(["admin", "agent"]);
const maximumTabBarWidth = 640;

function TabIcon({ color, name }: { color: ColorValue; name: IconName }) {
  return <IconSymbol name={name} color={String(color)} size={22} />;
}

export default function WebTabsLayout() {
  const bootstrap = useBootstrap();
  const { signOut } = useAuth();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const newConversationCount = useNewConversationCount(bootstrap.isSuccess);

  useEmployeePresence(
    bootstrap.data?.session.role === "admin" || bootstrap.data?.session.role === "agent",
  );

  if (bootstrap.isLoading) return <LoadingScreen label="جارٍ تجهيز حسابك…" />;

  if (bootstrap.error && "status" in bootstrap.error && bootstrap.error.status === 401) {
    return <Redirect href="/login" />;
  }

  if (bootstrap.isError) {
    return (
      <ErrorState
        title="تعذر تجهيز الحساب"
        message={bootstrap.error.message}
        onRetry={() => void bootstrap.refetch()}
      />
    );
  }

  if (
    bootstrap.data?.session.role === "specialist" ||
    bootstrap.data?.session.role === "driver"
  ) {
    return <Redirect href="/field/orders" />;
  }

  if (!bootstrap.data || !customerServiceRoles.has(bootstrap.data.session.role)) {
    return (
      <View style={{ flex: 1, justifyContent: "center", backgroundColor: colors.background }}>
        <EmptyState
          icon="lock"
          title="الواجهة غير متاحة لهذا الدور بعد"
          detail="النسخة الحالية مخصصة لفريق خدمة العملاء والإدارة."
        />
        <View style={{ padding: spacing.xl }}>
          <PrimaryButton
            label="تسجيل الخروج"
            tone="danger"
            variant="tinted"
            icon="rectangle.portrait.and.arrow.right"
            onPress={() => void signOut()}
          />
        </View>
      </View>
    );
  }

  const unreadCount = newConversationCount.data ?? 0;
  const tabBarWidth = Math.min(width - spacing["2xl"], maximumTabBarWidth);

  return (
    <Tabs
      initialRouteName="inbox"
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.brand,
        tabBarInactiveTintColor: colors.textTertiary,
        tabBarActiveBackgroundColor: colors.brandSoft,
        tabBarHideOnKeyboard: true,
        tabBarLabelStyle: {
          ...type.caption,
          marginBottom: spacing.xs,
        },
        tabBarItemStyle: {
          minHeight: hitSize.comfortable,
          margin: spacing.xs,
          borderRadius: radius.lg,
        },
        tabBarStyle: {
          position: "absolute",
          left: (width - tabBarWidth) / 2,
          bottom: spacing.md,
          width: tabBarWidth,
          height: 72,
          paddingTop: spacing.xs,
          paddingBottom: spacing.xs,
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          borderTopWidth: 1,
          borderRadius: radius["2xl"],
          shadowColor: colors.text,
          shadowOffset: { width: 0, height: 6 },
          shadowOpacity: 0.12,
          shadowRadius: 18,
          elevation: 8,
        },
      }}
    >
      <Tabs.Screen
        name="inbox"
        options={{
          title: "المحادثات",
          tabBarIcon: ({ color }) => <TabIcon name="message" color={color} />,
          tabBarBadge: unreadCount > 0 ? unreadCount : undefined,
          tabBarBadgeStyle: { backgroundColor: colors.danger, color: colors.onDanger },
        }}
      />
      <Tabs.Screen
        name="orders"
        options={{
          title: "الطلبات",
          tabBarIcon: ({ color }) => <TabIcon name="calendar" color={color} />,
        }}
      />
      <Tabs.Screen
        name="reports"
        options={{
          title: "التقارير",
          href: bootstrap.data.capabilities.canViewReports ? undefined : null,
          tabBarIcon: ({ color }) => <TabIcon name="chart.bar" color={color} />,
        }}
      />
      <Tabs.Screen
        name="account"
        options={{
          title: "الحساب",
          tabBarIcon: ({ color }) => <TabIcon name="person.crop.circle" color={color} />,
        }}
      />
    </Tabs>
  );
}
