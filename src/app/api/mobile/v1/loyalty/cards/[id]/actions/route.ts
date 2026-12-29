import { loyaltyCardAction } from "@/lib/loyalty-api";
import { mobileCaller, mobileReply } from "../../../_caller";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await mobileCaller(request);
  if (auth.response) return auth.response;
  const { id } = await params;
  return mobileReply(await loyaltyCardAction(id, await request.json().catch(() => null), auth.caller));
}
