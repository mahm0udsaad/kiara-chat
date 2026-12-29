import { NextResponse } from "next/server";
import { denyIfRouted } from "@/lib/conversation-access";
import { loyaltyChatSend } from "@/lib/loyalty-chat";
import { getKiaraSession } from "@/lib/tenant";

/** POST { kind: invite | update, body, senderAccountId?, idempotencyKey? } */
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getKiaraSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
      { status: 401 },
    );
  }
  const { id } = await params;
  const denied = await denyIfRouted(id, session);
  if (denied) return denied;
  const result = await loyaltyChatSend(id, await request.json().catch(() => null), session);
  return NextResponse.json(result.body, { status: result.status });
}
