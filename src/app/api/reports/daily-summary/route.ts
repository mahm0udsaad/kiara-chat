import { NextResponse } from "next/server";

import {
  DailySummaryInputError,
  recentDailySummaries,
  saveDailySummary,
  summarizeDailyChats,
  validateSummaryDay,
} from "@/lib/daily-chat-summary";
import { getKiaraSession } from "@/lib/tenant";

export const maxDuration = 120;

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

async function ownerOnly() {
  const session = await getKiaraSession();
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (!session.isOwner) return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  return { session };
}

/**
 * GET — saved summaries, newest first. `saved` is the newest of them, kept
 * for app bundles from before the history list.
 */
export async function GET(request: Request) {
  const auth = await ownerOnly();
  if (auth.response) return auth.response;
  try {
    const day = validateSummaryDay(new URL(request.url).searchParams.get("day"));
    const history = await recentDailySummaries();
    return NextResponse.json({ day, saved: history[0] ?? null, history }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof DailySummaryInputError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[daily-summary]", error);
    return NextResponse.json({ error: "تعذّر تحميل ملخص اليوم" }, { status: 500 });
  }
}

/** POST { day } — the button: read the day's chats and save a new summary beside the earlier ones. */
export async function POST(request: Request) {
  const auth = await ownerOnly();
  if (auth.response) return auth.response;
  const body = (await request.json().catch(() => ({}))) as { day?: unknown };
  try {
    const summary = await summarizeDailyChats(typeof body.day === "string" ? body.day : null);
    if (!summary) {
      return NextResponse.json({ error: "خدمة الذكاء الاصطناعي غير مفعّلة" }, { status: 422 });
    }
    const saved = await saveDailySummary(summary, auth.session.teamMemberId);
    return NextResponse.json({ day: summary.day, saved }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof DailySummaryInputError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[daily-summary]", error);
    return NextResponse.json({ error: "تعذّر تلخيص محادثات اليوم" }, { status: 500 });
  }
}
