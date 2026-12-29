import { NextResponse } from "next/server";
import { getKiaraSession } from "@/lib/tenant";
import type { LoyaltyCaller, LoyaltyResult } from "@/lib/loyalty-api";

/** The web dashboard's caller, from its cookie session. */
export async function webCaller(): Promise<LoyaltyCaller | null> {
  const session = await getKiaraSession();
  if (!session) return null;
  return {
    userId: session.userId,
    teamMemberId: session.teamMemberId,
    isAdmin: session.role === "admin" || session.isOwner,
  };
}

export const unauthorized = () =>
  NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Unauthorized" } }, { status: 401 });

export const reply = (result: LoyaltyResult) =>
  NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
