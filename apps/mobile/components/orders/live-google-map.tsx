import type { GeoPoint, TrackingPoint } from "@/types/api";

/**
 * The interactive Google map of a trip is web-only for now (see
 * `live-google-map.web.tsx`). A native map needs a store build, so on phones
 * the tracking card keeps its drawn path.
 */
export const liveGoogleMapAvailable = false;

export function LiveGoogleMap(_props: {
  points: TrackingPoint[];
  places: { start: GeoPoint | null; specialist: GeoPoint | null; client: GeoPoint | null };
  latest: GeoPoint | null;
  live: boolean;
  names?: { driver?: string | null; specialist?: string | null; client?: string | null };
}) {
  return null;
}
