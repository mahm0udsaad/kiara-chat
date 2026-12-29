import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { findCardBySerial, getLoyaltySettings, type LoyaltyCardRow } from "@/lib/loyalty";
import { buildPass, walletPassTypeId } from "@/lib/loyalty-wallet";

/**
 * Apple's PassKit web service for the loyalty card (webServiceURL is
 * `<origin>/api/wallet`; Apple appends `/v1/...`).
 *
 *   POST   v1/devices/:device/registrations/:passType/:serial  — pass added
 *   DELETE v1/devices/:device/registrations/:passType/:serial  — pass removed
 *   GET    v1/devices/:device/registrations/:passType?passesUpdatedSince=
 *   GET    v1/passes/:passType/:serial                         — latest pass
 *   POST   v1/log
 *
 * Calls about one pass carry `Authorization: ApplePass <token>`, the pass's
 * own authentication token. Public in the middleware; this is the gate.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ path: string[] }> };

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function authorizedCard(request: Request, serial: string): Promise<LoyaltyCardRow | null> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^ApplePass\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const card = await findCardBySerial(serial);
  if (!card || !sameToken(match[1], card.auth_token)) return null;
  return card;
}

const empty = (status: number) => new NextResponse(null, { status });

export async function POST(request: Request, { params }: Params) {
  const path = (await params).path;
  if (path[0] === "log") {
    const body = await request.json().catch(() => null);
    console.warn("[wallet] device log", JSON.stringify(body)?.slice(0, 2000));
    return empty(200);
  }
  // devices/:device/registrations/:passType/:serial
  if (path[0] !== "devices" || path[2] !== "registrations" || path.length !== 5) return empty(404);
  const [, device, , passType, serial] = path;
  if (passType !== walletPassTypeId()) return empty(404);
  const card = await authorizedCard(request, serial);
  if (!card) return empty(401);

  const body = (await request.json().catch(() => null)) as { pushToken?: string } | null;
  const pushToken = body?.pushToken?.trim();
  if (!pushToken || !/^[A-Za-z0-9]{16,200}$/.test(pushToken)) return empty(400);

  const supabase = getAdminSupabaseClient();
  const { data: existing } = await supabase
    .from("loyalty_wallet_registrations")
    .select("device_library_id")
    .eq("device_library_id", device)
    .eq("serial_number", serial)
    .maybeSingle();
  const { error } = await supabase.from("loyalty_wallet_registrations").upsert({
    device_library_id: device,
    serial_number: serial,
    push_token: pushToken,
    updated_at: new Date().toISOString(),
  });
  if (error) {
    console.error("[wallet] registration failed", error);
    return empty(500);
  }
  if (!card.wallet_added_at) {
    await supabase
      .from("loyalty_cards")
      .update({ wallet_added_at: new Date().toISOString() })
      .eq("id", card.id);
  }
  return empty(existing ? 200 : 201);
}

export async function DELETE(request: Request, { params }: Params) {
  const path = (await params).path;
  if (path[0] !== "devices" || path[2] !== "registrations" || path.length !== 5) return empty(404);
  const [, device, , passType, serial] = path;
  if (passType !== walletPassTypeId()) return empty(404);
  if (!(await authorizedCard(request, serial))) return empty(401);
  await getAdminSupabaseClient()
    .from("loyalty_wallet_registrations")
    .delete()
    .eq("device_library_id", device)
    .eq("serial_number", serial);
  return empty(200);
}

export async function GET(request: Request, { params }: Params) {
  const path = (await params).path;

  // devices/:device/registrations/:passType — which of this phone's passes changed.
  if (path[0] === "devices" && path[2] === "registrations" && path.length === 4) {
    const [, device, , passType] = path;
    if (passType !== walletPassTypeId()) return empty(404);
    const supabase = getAdminSupabaseClient();
    const { data: regs } = await supabase
      .from("loyalty_wallet_registrations")
      .select("serial_number")
      .eq("device_library_id", device);
    const serials = (regs ?? []).map((row) => row.serial_number);
    if (serials.length === 0) return empty(204);

    let query = supabase
      .from("loyalty_cards")
      .select("serial_number, updated_at")
      .in("serial_number", serials);
    const since = new URL(request.url).searchParams.get("passesUpdatedSince");
    if (since && !Number.isNaN(Date.parse(since))) query = query.gt("updated_at", since);
    const { data: cards } = await query;
    if (!cards?.length) return empty(204);
    const lastUpdated = cards
      .map((row) => row.updated_at)
      .sort()
      .at(-1)!;
    return NextResponse.json({
      serialNumbers: cards.map((row) => row.serial_number),
      lastUpdated,
    });
  }

  // passes/:passType/:serial — the pass itself.
  if (path[0] === "passes" && path.length === 3) {
    const [, passType, serial] = path;
    if (passType !== walletPassTypeId()) return empty(404);
    const card = await authorizedCard(request, serial);
    if (!card) return empty(401);

    const lastModified = new Date(card.updated_at);
    lastModified.setMilliseconds(0);
    const ifModifiedSince = request.headers.get("if-modified-since");
    if (ifModifiedSince && Date.parse(ifModifiedSince) >= lastModified.getTime()) {
      return empty(304);
    }
    const pass = await buildPass(card, await getLoyaltySettings());
    if (!pass) return empty(503);
    return new NextResponse(new Uint8Array(pass), {
      headers: {
        "Content-Type": "application/vnd.apple.pkpass",
        "Last-Modified": lastModified.toUTCString(),
        "Cache-Control": "no-store",
      },
    });
  }

  return empty(404);
}
