import { requireAdmin } from "@/lib/tenant";
import { getBotSettings } from "@/lib/ai-settings";
import { listCatalog } from "@/lib/catalog";
import { listSavedReplies } from "@/lib/saved-replies";
import { getWelcomeSettings, WELCOME_QUIET_DAYS } from "@/lib/welcome-message";
import { getRekazConnectionStatus } from "@/lib/rekaz-connection";
import { getLoyaltyOverview, getLoyaltySettings } from "@/lib/loyalty";
import { walletConfigured } from "@/lib/loyalty-wallet";
import { SettingsClient } from "@/components/settings-client";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  await requireAdmin();
  const [bot, welcome, savedReplies, catalog, rekaz, loyalty] = await Promise.all([
    getBotSettings(),
    getWelcomeSettings(),
    listSavedReplies(),
    listCatalog(),
    // A failure here must not take the whole settings page down with it.
    getRekazConnectionStatus().catch((error) => {
      console.error("[settings] Rekaz connection status unavailable", error);
      return null;
    }),
    // Same: the loyalty tables may not exist until the migration is applied.
    getLoyaltySettings()
      .then(async (settings) => ({ settings, overview: await getLoyaltyOverview(settings) }))
      .catch((error) => {
        console.error("[settings] loyalty program unavailable", error);
        return null;
      }),
  ]);
  return (
    <SettingsClient
      bot={bot}
      welcome={welcome}
      welcomeQuietDays={WELCOME_QUIET_DAYS}
      savedReplies={savedReplies}
      catalog={catalog}
      rekaz={rekaz}
      loyalty={loyalty ? { ...loyalty, walletReady: walletConfigured() } : null}
    />
  );
}
