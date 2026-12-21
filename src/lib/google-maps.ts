import "server-only";

import type { Point } from "@/lib/punctuality-core";

/**
 * Google Maps Platform, server side only.
 *
 * `GOOGLE_MAPS_SERVER_KEY` is a key restricted to the Routes and Maps Static
 * APIs. It never leaves the server: the apps get road distances from our API
 * and map pictures through `/api/mobile/v1/maps/tap`, never the key itself.
 *
 * Off switches, no app release needed:
 *   GOOGLE_ROUTES=off       road distances fall back to OSRM / straight line
 *   GOOGLE_STATIC_MAPS=off  tap snapshots keep their distance, lose the picture
 *
 * `GOOGLE_ROUTES_TRAFFIC=on` asks for traffic-aware times. Google bills that
 * at its higher ("Pro") rate, so it stays off until the owner wants it.
 */

const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const STATIC_MAPS_URL = "https://maps.googleapis.com/maps/api/staticmap";
const ROUTE_TIMEOUT_MS = 4_000;

function serverKey(): string | null {
  const key = process.env.GOOGLE_MAPS_SERVER_KEY?.trim();
  return key ? key : null;
}

function switchedOff(name: string): boolean {
  return process.env[name]?.trim().toLowerCase() === "off";
}

export function googleRoutesEnabled(): boolean {
  return Boolean(serverKey()) && !switchedOff("GOOGLE_ROUTES");
}

export function googleStaticMapsEnabled(): boolean {
  return Boolean(serverKey()) && !switchedOff("GOOGLE_STATIC_MAPS");
}

/*
 * The tracking card asks for the same drive every 20–30 s while it is open.
 * Positions rounded to ~110 m and answers kept two minutes turn that into a
 * handful of billed requests per trip. Per server instance, which is enough:
 * a cold instance only costs one extra request.
 */
const ROUTE_CACHE_MS = 2 * 60_000;
const ROUTE_CACHE_MAX = 500;
const routeCache = new Map<string, { at: number; value: GoogleRoute }>();

type GoogleRoute = { distanceMetres: number; durationSeconds: number };

function cacheKey(a: Point, b: Point): string {
  const round = (value: number) => value.toFixed(3);
  return `${round(a.lat)},${round(a.lng)}>${round(b.lat)},${round(b.lng)}`;
}

/** Seconds in Google's "123s" duration format, or NaN. */
export function parseGoogleDuration(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(value.trim());
  return match ? Math.round(Number(match[1])) : NaN;
}

/**
 * Driving distance and time from Google Routes, or null when Google is off,
 * slow, or answers with no route. Callers keep their own fallback.
 */
export async function googleRoute(a: Point, b: Point): Promise<GoogleRoute | null> {
  const key = serverKey();
  if (!key || switchedOff("GOOGLE_ROUTES")) return null;

  const cacheId = cacheKey(a, b);
  const cached = routeCache.get(cacheId);
  if (cached && Date.now() - cached.at < ROUTE_CACHE_MS) return cached.value;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ROUTE_TIMEOUT_MS);
  try {
    const response = await fetch(ROUTES_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        // Only the two numbers: the field mask is also what Google bills by.
        "X-Goog-FieldMask": "routes.distanceMeters,routes.duration",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } },
        destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
        travelMode: "DRIVE",
        routingPreference:
          process.env.GOOGLE_ROUTES_TRAFFIC?.trim().toLowerCase() === "on"
            ? "TRAFFIC_AWARE"
            : "TRAFFIC_UNAWARE",
      }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      routes?: { distanceMeters?: number; duration?: string }[];
    };
    const route = payload.routes?.[0];
    const distanceMetres = Math.round(Number(route?.distanceMeters));
    const durationSeconds = parseGoogleDuration(route?.duration);
    if (!Number.isFinite(distanceMetres) || !Number.isFinite(durationSeconds)) return null;

    const value = { distanceMetres, durationSeconds };
    if (routeCache.size >= ROUTE_CACHE_MAX) {
      const oldest = routeCache.keys().next().value;
      if (oldest !== undefined) routeCache.delete(oldest);
    }
    routeCache.set(cacheId, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A Maps Static picture of where the driver's phone was (red, "D") and where
 * he should have been (green, "C"), joined by a line. Static Maps labels
 * take one Latin letter or digit only, so the legend is in the app. Null when Google is off.
 */
export function staticTapMapUrl(input: { driver: Point; target: Point | null }): string | null {
  const key = serverKey();
  if (!key || switchedOff("GOOGLE_STATIC_MAPS")) return null;
  const point = (p: Point) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  const params = new URLSearchParams({
    size: "600x320",
    scale: "2",
    language: "ar",
    region: "SA",
    maptype: "roadmap",
    key,
  });
  params.append("markers", `color:red|label:D|${point(input.driver)}`);
  if (input.target) {
    params.append("markers", `color:green|label:C|${point(input.target)}`);
    params.append("path", `color:0x1d4ed8cc|weight:4|${point(input.driver)}|${point(input.target)}`);
  } else {
    params.set("zoom", "16");
  }
  return `${STATIC_MAPS_URL}?${params.toString()}`;
}
