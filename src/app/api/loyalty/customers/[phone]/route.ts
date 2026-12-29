import { loyaltyCustomerCreate, loyaltyCustomerGet } from "@/lib/loyalty-api";
import { reply, unauthorized, webCaller } from "../../_session";

/** GET/POST /api/loyalty/customers/:phone — her card; POST gives her one. */
export const runtime = "nodejs";

type Params = { params: Promise<{ phone: string }> };

export async function GET(_request: Request, { params }: Params) {
  if (!(await webCaller())) return unauthorized();
  return reply(await loyaltyCustomerGet(decodeURIComponent((await params).phone)));
}

export async function POST(request: Request, { params }: Params) {
  const caller = await webCaller();
  if (!caller) return unauthorized();
  const phone = decodeURIComponent((await params).phone);
  return reply(await loyaltyCustomerCreate(phone, await request.json().catch(() => null), caller));
}
