import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { googleStaticMapsEnabled } from "@/lib/google-maps";
import { clientPointOf } from "@/lib/punctuality";
import { coordinatesFromText, finitePoint, type Point } from "@/lib/punctuality-core";
import { getAdminSupabaseClient } from "@/lib/supabase/admin";
import { tapSnapshot, type TapFix, type TapSnapshot } from "@/lib/tap-snapshot";
import { KIARA_RESTAURANT_ID } from "@/lib/tenant";

/**
 * Tap snapshots for the driver report: for each «وصلت للأخصائية» /
 * «وصلت للعميلة» tap, the trip GPS fix nearest it and its distance to the pin.
 * Read-only, and only ever after the fact: nothing here touches a step.
 */

export type TapStep = "specialist" | "client";

export type TapLocation = TapSnapshot & {
  /**
   * Same-origin path of a map picture of this tap (driver's fix, the pin, a
   * line between). Signed and expiring, so it loads in an <img> / <Image>
   * with no session. Null when Google Static Maps is off or there is no fix.
   */
  mapPath: string | null;
};

export type TapRequest = {
  orderId: string;
  specialistAt: string | null;
  clientAt: string | null;
};

const CHUNK = 100;
const PAGE = 1000;

function chunks<T>(values: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < values.length; at += size) out.push(values.slice(at, at + size));
  return out;
}

// --- signed map links -------------------------------------------------------

const MAP_LINK_TTL_SECONDS = 7 * 24 * 60 * 60;
export const TAP_MAP_ROUTE = "/api/mobile/v1/maps/tap";

function linkSecret(): string | null {
  const base = process.env.MAPS_LINK_SECRET?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  // Derived, so the service key itself is never what signs a public URL.
  return base ? createHmac("sha256", base).update("kiara:tap-map:v1").digest("hex") : null;
}

function signature(orderId: string, step: TapStep, expires: number, secret: string): string {
  return createHmac("sha256", secret).update(`${orderId}|${step}|${expires}`).digest("base64url");
}

export function signedTapMapPath(orderId: string, step: TapStep, nowMs = Date.now()): string | null {
  const secret = linkSecret();
  if (!secret) return null;
  const expires = Math.floor(nowMs / 1000) + MAP_LINK_TTL_SECONDS;
  const params = new URLSearchParams({
    o: orderId,
    s: step,
    e: String(expires),
    g: signature(orderId, step, expires, secret),
  });
  return `${TAP_MAP_ROUTE}?${params.toString()}`;
}

export function verifyTapMapLink(params: URLSearchParams, nowMs = Date.now()):
  { orderId: string; step: TapStep } | null {
  const secret = linkSecret();
  const orderId = params.get("o") ?? "";
  const step = params.get("s");
  const expires = Number(params.get("e"));
  const given = params.get("g") ?? "";
  if (!secret || !orderId || (step !== "specialist" && step !== "client")) return null;
  if (!Number.isFinite(expires) || expires * 1000 < nowMs) return null;
  const expected = Buffer.from(signature(orderId, step, expires, secret));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return { orderId, step };
}

// --- pins -------------------------------------------------------------------

/*
 * A client pin can be a Google short link, and reading one costs a network
 * round trip. Kept per server instance: the same order is in every report
 * that covers its day.
 */
const clientPointCache = new Map<string, Point | null>();
const CLIENT_POINT_CACHE_MAX = 2_000;

async function cachedClientPoint(customerLocation: string, rekazLocation: unknown): Promise<Point | null> {
  const key = `${customerLocation}\u0000${JSON.stringify(rekazLocation ?? null)}`;
  if (clientPointCache.has(key)) return clientPointCache.get(key) ?? null;
  const point = await clientPointOf(customerLocation, rekazLocation).catch(() => null);
  if (clientPointCache.size >= CLIENT_POINT_CACHE_MAX) {
    const oldest = clientPointCache.keys().next().value;
    if (oldest !== undefined) clientPointCache.delete(oldest);
  }
  clientPointCache.set(key, point);
  return point;
}

/**
 * The pin without any network lookup: Rekaz's coordinates or a "lat, lng" /
 * full map link in the order. Used once the short-link budget is spent.
 */
function offlineClientPoint(customerLocation: string, rekazLocation: unknown): Point | null {
  if (rekazLocation && typeof rekazLocation === "object") {
    const loc = rekazLocation as { lat?: unknown; lng?: unknown; latitude?: unknown; longitude?: unknown };
    const point = finitePoint(loc.lat ?? loc.latitude, loc.lng ?? loc.longitude);
    if (point) return point;
  }
  if (typeof rekazLocation === "string") {
    const point = coordinatesFromText(rekazLocation);
    if (point) return point;
  }
  return coordinatesFromText(customerLocation);
}

/*
 * Reading short links is a round trip each. A month's report on a cold server
 * could hold ~100 of them, so lookups stop after this long; the rest of the
 * taps keep their position and just show no distance until the next load,
 * when the links already read are cached.
 */
const SHORT_LINK_BUDGET_MS = 6_000;

async function withConcurrency<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await work(items[index]!);
      }
    }),
  );
  return out;
}

// --- loading ----------------------------------------------------------------

type OrderPinRow = {
  id: string;
  customer_location: string | null;
  specialist_id: string | null;
  rekaz_source_id: string | null;
};

async function loadFixes(orderIds: string[]): Promise<Map<string, TapFix[]>> {
  const admin = getAdminSupabaseClient();
  const byOrder = new Map<string, TapFix[]>();
  for (const ids of chunks(orderIds)) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await admin
        .from("driver_trip_locations")
        .select("order_id, latitude, longitude, accuracy_meters, captured_at")
        .eq("restaurant_id", KIARA_RESTAURANT_ID)
        .in("order_id", ids)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as {
        order_id: string;
        latitude: number;
        longitude: number;
        accuracy_meters: number | null;
        captured_at: string;
      }[];
      for (const row of rows) {
        const list = byOrder.get(row.order_id) ?? [];
        list.push({
          lat: Number(row.latitude),
          lng: Number(row.longitude),
          accuracyMetres: row.accuracy_meters == null ? null : Number(row.accuracy_meters),
          capturedAt: row.captured_at,
        });
        byOrder.set(row.order_id, list);
      }
      if (rows.length < PAGE) break;
    }
  }
  return byOrder;
}

async function loadPins(orderIds: string[]): Promise<Map<string, { specialist: Point | null; client: Point | null }>> {
  const admin = getAdminSupabaseClient();
  const orders = (
    await Promise.all(
      chunks(orderIds).map(async (ids) => {
        const { data, error } = await admin
          .from("driver_orders")
          .select("id, customer_location, specialist_id, rekaz_source_id")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .in("id", ids);
        if (error) throw new Error(error.message);
        return (data ?? []) as OrderPinRow[];
      }),
    )
  ).flat();

  const specialistIds = [...new Set(orders.flatMap((order) => (order.specialist_id ? [order.specialist_id] : [])))];
  const sourceIds = [...new Set(orders.flatMap((order) => (order.rekaz_source_id ? [order.rekaz_source_id] : [])))];
  const [specialists, reservations] = await Promise.all([
    Promise.all(
      chunks(specialistIds).map(async (ids) => {
        const { data } = await admin
          .from("specialists")
          .select("id, pickup_latitude, pickup_longitude")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .in("id", ids);
        return (data ?? []) as { id: string; pickup_latitude: unknown; pickup_longitude: unknown }[];
      }),
    ).then((pages) => pages.flat()),
    Promise.all(
      chunks(sourceIds).map(async (ids) => {
        const { data } = await admin
          .from("rekaz_reservations")
          .select("source_id, location:payload->location")
          .eq("restaurant_id", KIARA_RESTAURANT_ID)
          .in("source_id", ids);
        return (data ?? []) as { source_id: string; location: unknown }[];
      }),
    ).then((pages) => pages.flat()),
  ]);
  const specialistPin = new Map(
    specialists.map((row) => [row.id, finitePoint(row.pickup_latitude, row.pickup_longitude)]),
  );
  const rekazLocation = new Map(reservations.map((row) => [row.source_id, row.location]));

  const deadline = Date.now() + SHORT_LINK_BUDGET_MS;
  const clientPoints = await withConcurrency(orders, 6, (order) => {
    const text = String(order.customer_location ?? "");
    const rekaz = order.rekaz_source_id ? rekazLocation.get(order.rekaz_source_id) ?? null : null;
    return Date.now() < deadline
      ? cachedClientPoint(text, rekaz)
      : Promise.resolve(offlineClientPoint(text, rekaz));
  });
  return new Map(
    orders.map((order, index) => [
      order.id,
      {
        specialist: order.specialist_id ? specialistPin.get(order.specialist_id) ?? null : null,
        client: clientPoints[index] ?? null,
      },
    ]),
  );
}

/**
 * Snapshots for many trips at once. A trip whose step was never tapped gets
 * null for that step. Any loading failure leaves the report without
 * snapshots rather than failing it: callers catch and carry on.
 */
export async function tapLocationsFor(
  requests: TapRequest[],
): Promise<Map<string, { specialist: TapLocation | null; client: TapLocation | null }>> {
  const wanted = requests.filter((request) => request.specialistAt || request.clientAt);
  const orderIds = [...new Set(wanted.map((request) => request.orderId))];
  if (!orderIds.length) return new Map();
  const [fixes, pins] = await Promise.all([loadFixes(orderIds), loadPins(orderIds)]);
  const pictures = googleStaticMapsEnabled();

  const locate = (orderId: string, step: TapStep, tapAt: string | null): TapLocation | null => {
    if (!tapAt) return null;
    const snapshot = tapSnapshot({
      tapAt,
      fixes: fixes.get(orderId) ?? [],
      target: pins.get(orderId)?.[step] ?? null,
    });
    return {
      ...snapshot,
      mapPath: pictures && snapshot.fix ? signedTapMapPath(orderId, step) : null,
    };
  };

  return new Map(
    wanted.map((request) => [
      request.orderId,
      {
        specialist: locate(request.orderId, "specialist", request.specialistAt),
        client: locate(request.orderId, "client", request.clientAt),
      },
    ]),
  );
}

/** One order's snapshot for the map picture route, from the stored taps. */
export async function tapLocationForOrder(orderId: string, step: TapStep): Promise<TapLocation | null> {
  const admin = getAdminSupabaseClient();
  const { data } = await admin
    .from("field_order_progress")
    .select("driver_arrived_at, driver_client_arrived_at")
    .eq("restaurant_id", KIARA_RESTAURANT_ID)
    .eq("order_id", orderId)
    .maybeSingle();
  const row = data as { driver_arrived_at: string | null; driver_client_arrived_at: string | null } | null;
  if (!row) return null;
  const found = await tapLocationsFor([
    { orderId, specialistAt: row.driver_arrived_at, clientAt: row.driver_client_arrived_at },
  ]);
  return found.get(orderId)?.[step] ?? null;
}
