import { loyaltyChatSend } from "@/lib/loyalty-chat";
import { authorizeMobileRequest } from "@/lib/mobile/http";
import { mobileReply } from "../../../loyalty/_caller";

/** POST { kind: invite | update, body, senderAccountId?, idempotencyKey } */
export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeMobileRequest(request);
  if (auth.response) return auth.response;
  const { id } = await params;
  return mobileReply(await loyaltyChatSend(id, await request.json().catch(() => null), auth.session));
}
