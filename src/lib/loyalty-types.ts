/**
 * The owner's loyalty settings, shared by the server and the settings screen.
 * Everything the card shows or says is in `loyalty-text.ts`, re-exported here.
 */
export * from "./loyalty-text";

export interface LoyaltySettings {
  enabled: boolean;
  cardTitle: string;
  terms: string;
  /** 0 switches the welcome discount off. */
  welcomePercent: number;
  welcomeDays: number;
  /** Paid services that earn the free one. */
  servicesRequired: number;
  servicesReward: string;
  /** Days to use the reward once earned; 0 = no limit. */
  servicesRewardDays: number;
  massageRequired: number;
  massageReward: string;
  massageRewardDays: number;
}

/** The same values as the column defaults in the loyalty migration. */
export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: true,
  cardTitle: "بطاقة ولاء كيارا",
  terms: "",
  welcomePercent: 15,
  welcomeDays: 40,
  servicesRequired: 3,
  servicesReward: "بدكير يد أو بدكير قدم",
  servicesRewardDays: 30,
  massageRequired: 5,
  massageReward: "جلسة مساج",
  massageRewardDays: 0,
};
