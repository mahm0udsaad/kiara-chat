import { loyaltyProgramGet, loyaltyProgramSave } from "@/lib/loyalty-api";
import { mobileCaller, mobileReply } from "../_caller";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await mobileCaller(request);
  if (auth.response) return auth.response;
  return mobileReply(await loyaltyProgramGet());
}

export async function PUT(request: Request) {
  const auth = await mobileCaller(request);
  if (auth.response) return auth.response;
  return mobileReply(await loyaltyProgramSave(await request.json().catch(() => null), auth.caller));
}
