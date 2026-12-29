import { NextResponse } from "next/server";
import { findCardByToken, getLoyaltySettings } from "@/lib/loyalty";
import { buildPass } from "@/lib/loyalty-wallet";

/**
 * GET /api/loyalty/pass/:token — the customer's card as a .pkpass. Safari on
 * iPhone opens it straight into «Add to Apple Wallet». Public: the card token
 * in the link is the credential.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const card = await findCardByToken(token);
  if (!card) return NextResponse.json({ error: "البطاقة غير موجودة" }, { status: 404 });

  try {
    const pass = await buildPass(card, await getLoyaltySettings());
    if (!pass) {
      return NextResponse.json({ error: "Apple Wallet غير مفعّل بعد" }, { status: 503 });
    }
    return new NextResponse(new Uint8Array(pass), {
      headers: {
        "Content-Type": "application/vnd.apple.pkpass",
        "Content-Disposition": 'attachment; filename="kiara-card.pkpass"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[loyalty] pass build failed", error);
    return NextResponse.json({ error: "تعذّر تجهيز البطاقة" }, { status: 500 });
  }
}
