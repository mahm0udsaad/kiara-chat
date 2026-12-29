import { loyaltyCardAction } from "@/lib/loyalty-api";
import { reply, unauthorized, webCaller } from "../../../_session";

/** POST /api/loyalty/cards/:id/actions — a visit, an undo, or a reward handed over */
export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const caller = await webCaller();
  if (!caller) return unauthorized();
  const { id } = await params;
  return reply(await loyaltyCardAction(id, await request.json().catch(() => null), caller));
}
