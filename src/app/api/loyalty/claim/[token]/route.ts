import { NextResponse } from "next/server";
import { LoyaltyError, claimReward, isTrack } from "@/lib/loyalty";

/**
 * POST /api/loyalty/claim/:token — «احصلي على المكافأة» on the customer's own
 * card, { track, stamps }: which row, and the count she was looking at. Public: the card token in the link is the credential.
 */
export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const body = (await request.json().catch(() => null)) as { track?: unknown; stamps?: unknown } | null;
    if (!isTrack(body?.track) || !Number.isInteger(body?.stamps)) {
      return NextResponse.json(
        { error: { code: "BAD_ACTION", message: "إجراء غير معروف" } },
        { status: 400 },
      );
    }
    await claimReward((await params).token, body.track, body.stamps as number);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof LoyaltyError) {
      const status = error.code === "LOYALTY_CARD_NOT_FOUND" ? 404 : 409;
      return NextResponse.json({ error: { code: error.code, message: error.message } }, { status });
    }
    console.error("[loyalty] claim failed", error);
    return NextResponse.json(
      { error: { code: "LOYALTY_FAILED", message: "تعذّر طلب المكافأة، حاولي مرة أخرى" } },
      { status: 500 },
    );
  }
}
