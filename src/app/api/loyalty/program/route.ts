import { loyaltyProgramGet, loyaltyProgramSave } from "@/lib/loyalty-api";
import { reply, unauthorized, webCaller } from "../_session";

/** GET/PUT /api/loyalty/program — the owner's settings and totals. */
export const runtime = "nodejs";

export async function GET() {
  const caller = await webCaller();
  if (!caller) return unauthorized();
  return reply(await loyaltyProgramGet());
}

export async function PUT(request: Request) {
  const caller = await webCaller();
  if (!caller) return unauthorized();
  return reply(await loyaltyProgramSave(await request.json().catch(() => null), caller));
}
