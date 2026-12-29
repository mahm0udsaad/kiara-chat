import { NextResponse } from "next/server";
import { authorizeMobileRequest, mobileData, mobileError } from "@/lib/mobile/http";
import type { LoyaltyCaller, LoyaltyResult } from "@/lib/loyalty-api";

export async function mobileCaller(
  request: Request,
): Promise<{ caller: LoyaltyCaller; response?: never } | { caller?: never; response: NextResponse }> {
  const auth = await authorizeMobileRequest(request);
  if (auth.response) return { response: auth.response };
  return {
    caller: {
      userId: auth.session.userId,
      teamMemberId: auth.session.teamMemberId,
      isAdmin: auth.session.role === "admin" || auth.session.isOwner,
    },
  };
}

/** Mobile envelope: `{ data }` on success, `{ error: { code, message } }` otherwise. */
export function mobileReply(result: LoyaltyResult): NextResponse {
  if (result.status < 400) return mobileData(result.body, result.status);
  const error = (result.body as { error: { code: string; message: string } }).error;
  return mobileError(result.status, error.code, error.message);
}
