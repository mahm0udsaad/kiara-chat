import { loyaltyMessageSend } from "@/lib/loyalty-api";
import { mobileCaller, mobileReply } from "../_caller";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const auth = await mobileCaller(request);
  if (auth.response) return auth.response;
  return mobileReply(await loyaltyMessageSend(await request.json().catch(() => null), auth.caller));
}
