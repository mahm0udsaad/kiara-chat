import { loyaltyMessageSend } from "@/lib/loyalty-api";
import { reply, unauthorized, webCaller } from "../_session";

/** POST /api/loyalty/messages { body, cardId? } — a Wallet message to card holders. */
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const caller = await webCaller();
  if (!caller) return unauthorized();
  return reply(await loyaltyMessageSend(await request.json().catch(() => null), caller));
}
