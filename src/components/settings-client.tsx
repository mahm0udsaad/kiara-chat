"use client";

import { Settings } from "lucide-react";
import { BotSettingsCard } from "@/components/bot-settings-card";
import { CatalogManager } from "@/components/catalog-manager";
import { LoyaltyProgramCard } from "@/components/loyalty-program-card";
import { RekazConnectCard } from "@/components/rekaz-connect-card";
import { SavedRepliesManager } from "@/components/saved-replies-manager";
import { WelcomeMessageCard } from "@/components/welcome-message-card";
import type { BotSettings } from "@/lib/bot-schedule";
import type { CatalogItem } from "@/lib/catalog";
import type { LoyaltyOverview } from "@/lib/loyalty";
import type { LoyaltySettings } from "@/lib/loyalty-types";
import type { RekazConnectionStatus } from "@/lib/rekaz-connection";
import type { SavedReply } from "@/lib/saved-replies";
import type { WelcomeSettings } from "@/lib/welcome-message";
export function SettingsClient({
  bot,
  welcome,
  welcomeQuietDays,
  savedReplies,
  catalog,
  rekaz,
  loyalty,
}: {
  bot: BotSettings;
  welcome: WelcomeSettings;
  welcomeQuietDays: number;
  savedReplies: SavedReply[];
  catalog: CatalogItem[];
  rekaz: RekazConnectionStatus | null;
  loyalty: { settings: LoyaltySettings; overview: LoyaltyOverview; walletReady: boolean } | null;
}) {
  return (
    <div className="mx-auto max-w-lg px-4 py-6" dir="rtl">
      <div className="mb-5 flex items-center gap-2">
        <Settings size={20} className="text-[var(--brand)]" aria-hidden="true" />
        <h1 className="text-lg font-bold text-[var(--foreground)]">
          الإعدادات
        </h1>
      </div>

      <p className="mb-5 text-sm text-muted-foreground">
        تكلفة كل مشوار تُسجل يدوياً حسب المسافة من داخل تفاصيل الطلب، ويمكن
        تعديلها حتى بعد اكتمال الطلب.
      </p>

      <RekazConnectCard initial={rekaz} />
      <SavedRepliesManager initial={savedReplies} />
      <CatalogManager initial={catalog} />
      {loyalty ? (
        <LoyaltyProgramCard
          initial={loyalty.settings}
          overview={loyalty.overview}
          walletReady={loyalty.walletReady}
        />
      ) : null}
      <WelcomeMessageCard initial={welcome} quietDays={welcomeQuietDays} />
      <BotSettingsCard initial={bot} />
    </div>
  );
}
