import { googleStaticMapsEnabled, staticTapMapUrl } from "@/lib/google-maps";
import { tapLocationForOrder, verifyTapMapLink } from "@/lib/tap-locations";

export const dynamic = "force-dynamic";

/**
 * The map picture of one tap snapshot: where the driver's phone was and the
 * pin it was measured against. The link is signed by the report that listed
 * it and expires, so an <img> / <Image> can load it with no session, and the
 * route never draws a map for coordinates the caller chose. The Google key
 * stays here; the picture is streamed through.
 */
export async function GET(request: Request) {
  const link = verifyTapMapLink(new URL(request.url).searchParams);
  if (!link) return new Response("Not found", { status: 404 });
  if (!googleStaticMapsEnabled()) return new Response("Maps off", { status: 404 });

  try {
    const location = await tapLocationForOrder(link.orderId, link.step);
    if (!location?.fix) return new Response("No position", { status: 404 });
    const url = staticTapMapUrl({
      driver: { lat: location.fix.lat, lng: location.fix.lng },
      target: location.target,
    });
    if (!url) return new Response("Maps off", { status: 404 });
    const picture = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    const contentType = picture.headers.get("content-type") ?? "";
    if (!picture.ok || !contentType.startsWith("image/")) {
      return new Response("Map unavailable", { status: 502 });
    }
    return new Response(picture.body, {
      headers: {
        "Content-Type": contentType,
        // The tap and its fix never change, so the picture can be kept.
        "Cache-Control": "private, max-age=86400",
      },
    });
  } catch {
    return new Response("Map unavailable", { status: 502 });
  }
}
