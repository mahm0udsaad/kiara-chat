import {
  DailySummaryInputError,
  recentDailySummaries,
  saveDailySummary,
  summarizeDailyChats,
  validateSummaryDay,
} from "@/lib/daily-chat-summary";
import { authorizeMobileRequest, mobileData, mobileError, mobileServerError } from "@/lib/mobile/http";

export const maxDuration = 120;

/**
 * GET — saved summaries, newest first. `saved` is the newest of them, kept
 * for app bundles from before the history list.
 */
export async function GET(request: Request) {
  const auth = await authorizeMobileRequest(request);
  if (auth.response) return auth.response;
  if (!auth.session.isOwner) {
    return mobileError(403, "OWNER_REQUIRED", "ملخص اليوم متاح للمالكة فقط");
  }
  try {
    const day = validateSummaryDay(new URL(request.url).searchParams.get("day"));
    const history = await recentDailySummaries();
    return mobileData({ day, saved: history[0] ?? null, history });
  } catch (error) {
    if (error instanceof DailySummaryInputError) return mobileError(400, "INVALID_DAY", error.message);
    return mobileServerError(error, "DAILY_SUMMARY_LOAD_FAILED", "تعذّر تحميل ملخص اليوم");
  }
}

/** POST { day } — the button: read the day's chats and save a new summary beside the earlier ones. */
export async function POST(request: Request) {
  const auth = await authorizeMobileRequest(request);
  if (auth.response) return auth.response;
  if (!auth.session.isOwner) {
    return mobileError(403, "OWNER_REQUIRED", "ملخص اليوم متاح للمالكة فقط");
  }
  const body = (await request.json().catch(() => ({}))) as { day?: unknown };
  try {
    const summary = await summarizeDailyChats(typeof body.day === "string" ? body.day : null);
    if (!summary) return mobileError(422, "AI_UNAVAILABLE", "خدمة الذكاء الاصطناعي غير مفعّلة");
    const saved = await saveDailySummary(summary, auth.session.teamMemberId);
    return mobileData({ day: summary.day, saved });
  } catch (error) {
    if (error instanceof DailySummaryInputError) return mobileError(400, "INVALID_DAY", error.message);
    return mobileServerError(error, "DAILY_SUMMARY_FAILED", "تعذّر تلخيص محادثات اليوم");
  }
}
