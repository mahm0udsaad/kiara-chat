import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { cardLink, findCardByToken } from "@/lib/loyalty";

/**
 * GET /api/loyalty/qr/:token — a PNG QR of the customer's card link, for the
 * specialist to show on her phone and the customer to scan with her camera.
 * Public like the link itself; it encodes nothing the link does not.
 */
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const card = await findCardByToken(token);
  if (!card) return NextResponse.json({ error: "not found" }, { status: 404 });
  const png = await QRCode.toBuffer(cardLink(card.public_token), {
    width: 640,
    margin: 2,
    errorCorrectionLevel: "M",
    color: { dark: "#172777", light: "#ffffff" },
  });
  return new NextResponse(new Uint8Array(png), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=86400, immutable",
    },
  });
}
