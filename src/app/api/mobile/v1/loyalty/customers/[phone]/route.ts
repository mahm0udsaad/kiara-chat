import { loyaltyCustomerCreate, loyaltyCustomerGet } from "@/lib/loyalty-api";
import { mobileCaller, mobileReply } from "../../_caller";

export const runtime = "nodejs";

type Params = { params: Promise<{ phone: string }> };

export async function GET(request: Request, { params }: Params) {
  const auth = await mobileCaller(request);
  if (auth.response) return auth.response;
  return mobileReply(await loyaltyCustomerGet(decodeURIComponent((await params).phone)));
}

export async function POST(request: Request, { params }: Params) {
  const auth = await mobileCaller(request);
  if (auth.response) return auth.response;
  const phone = decodeURIComponent((await params).phone);
  return mobileReply(await loyaltyCustomerCreate(phone, await request.json().catch(() => null), auth.caller));
}
