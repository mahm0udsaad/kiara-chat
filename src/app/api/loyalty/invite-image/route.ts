import { NextResponse } from "next/server";
import { getLoyaltySettings } from "@/lib/loyalty";
import { invitePng } from "@/lib/loyalty-wallet";

/**
 * GET /api/loyalty/invite-image — the picture sent with the chat invite, for
 * the confirmation preview and the link preview. The same for everyone and
 * public: a logo and empty stamps.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const png = await invitePng(await getLoyaltySettings());
  return new NextResponse(new Uint8Array(png), {
    headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" },
  });
}
