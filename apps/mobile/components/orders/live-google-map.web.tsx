import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { radius, rtlText, spacing, type } from "@/constants/theme";
import { useTheme } from "@/providers/theme-provider";
import type { GeoPoint, TrackingPoint } from "@/types/api";

/**
 * A live Google map of one trip for customer service on the web: the driver's
 * dot, the path he drove, and the start / specialist / client pins.
 *
 * The browser key (`EXPO_PUBLIC_GOOGLE_MAPS_BROWSER_KEY`) is public by design
 * and only works from our web addresses; Google restricts it by referrer.
 * Google bills a map once per load, so the card's 20–30 s refresh only moves
 * the markers on the map already loaded and costs nothing more.
 *
 * Without the key, or if Google fails to load, the card falls back to its
 * drawn path: this is evidence beside the order, never a gate.
 */

const BROWSER_KEY = (process.env.EXPO_PUBLIC_GOOGLE_MAPS_BROWSER_KEY ?? "").trim();

export const liveGoogleMapAvailable = Boolean(BROWSER_KEY);

let loader: Promise<any> | null = null;

function loadGoogleMaps(): Promise<any> {
  const existing = (globalThis as any).google?.maps;
  if (existing?.Map) return Promise.resolve(existing);
  if (loader) return loader;
  loader = new Promise((resolve, reject) => {
    const callback = "__kiaraGoogleMapsReady";
    (globalThis as any)[callback] = () => resolve((globalThis as any).google.maps);
    const script = document.createElement("script");
    const params = new URLSearchParams({
      key: BROWSER_KEY,
      v: "weekly",
      language: "ar",
      region: "SA",
      loading: "async",
      callback,
    });
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.async = true;
    script.onerror = () => {
      loader = null;
      reject(new Error("GOOGLE_MAPS_LOAD_FAILED"));
    };
    document.head.appendChild(script);
  });
  return loader;
}

const toLatLng = (point: GeoPoint) => ({ lat: point.lat, lng: point.lng });

export function LiveGoogleMap({
  points,
  places,
  latest,
  live,
}: {
  points: TrackingPoint[];
  places: { start: GeoPoint | null; specialist: GeoPoint | null; client: GeoPoint | null };
  latest: GeoPoint | null;
  live: boolean;
}) {
  const { colors } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<{
    maps: any;
    map: any;
    path: any;
    driver: any;
    pins: Record<"start" | "specialist" | "client", any>;
    framed: boolean;
  } | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  // Load Google once and build the map.
  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps()
      .then((maps) => {
        if (cancelled || !containerRef.current) return;
        const map = new maps.Map(containerRef.current, {
          center: { lat: 24.7136, lng: 46.6753 },
          zoom: 12,
          clickableIcons: false,
          streetViewControl: false,
          mapTypeControl: false,
          fullscreenControl: true,
          gestureHandling: "cooperative",
        });
        const pin = (label: string, color: string) =>
          new maps.Marker({
            map: null,
            label: { text: label, color: "#ffffff", fontWeight: "700" },
            icon: {
              path: maps.SymbolPath.CIRCLE,
              scale: 11,
              fillColor: color,
              fillOpacity: 1,
              strokeColor: "#ffffff",
              strokeWeight: 2,
            },
          });
        mapRef.current = {
          maps,
          map,
          path: new maps.Polyline({ map, strokeColor: "#2b3aa8", strokeOpacity: 0.9, strokeWeight: 4 }),
          driver: new maps.Marker({
            map: null,
            title: "السائق",
            zIndex: 10,
            icon: {
              path: maps.SymbolPath.CIRCLE,
              scale: 9,
              fillColor: "#2b3aa8",
              fillOpacity: 1,
              strokeColor: "#ffffff",
              strokeWeight: 3,
            },
          }),
          pins: {
            start: pin("ا", "#6b7280"),
            specialist: pin("خ", "#7c3aed"),
            client: pin("ع", "#15803d"),
          },
          framed: false,
        };
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("failed");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Move the markers on every refresh; frame the trip only the first time so
  // a zoom or drag by the user is not undone 20 s later.
  useEffect(() => {
    const current = mapRef.current;
    if (state !== "ready" || !current) return;
    const { maps, map, path, driver, pins } = current;
    path.setPath(points.map(toLatLng));
    for (const key of ["start", "specialist", "client"] as const) {
      const place = places[key];
      pins[key].setPosition(place ? toLatLng(place) : null);
      pins[key].setMap(place ? map : null);
    }
    driver.setPosition(latest ? toLatLng(latest) : null);
    driver.setMap(latest ? map : null);
    driver.setOpacity(live ? 1 : 0.55);

    if (!current.framed) {
      const bounds = new maps.LatLngBounds();
      let any = 0;
      for (const point of [...points, latest, places.start, places.specialist, places.client]) {
        if (!point) continue;
        bounds.extend(toLatLng(point));
        any += 1;
      }
      if (any > 1) map.fitBounds(bounds, 48);
      else if (any === 1) {
        map.setCenter(bounds.getCenter());
        map.setZoom(15);
      }
      if (any) current.framed = true;
    }
  }, [state, points, places, latest, live]);

  if (state === "failed") return null;
  return (
    <View style={{ gap: spacing.xs }}>
      <View
        style={{
          height: 320,
          borderRadius: radius.lg,
          overflow: "hidden",
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surfaceSunken,
        }}
      >
        <div ref={containerRef} style={{ width: "100%", height: "100%" }} />
      </View>
      {state === "loading" ? (
        <Text style={{ ...type.caption, ...rtlText, color: colors.textTertiary }}>جارٍ تحميل خريطة Google…</Text>
      ) : null}
    </View>
  );
}
