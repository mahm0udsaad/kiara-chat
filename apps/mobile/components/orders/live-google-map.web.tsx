import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { radius, rtlText, spacing, type } from "@/constants/theme";
import { useTheme } from "@/providers/theme-provider";
import type { GeoPoint, TrackingPoint } from "@/types/api";

/**
 * A live Google map of one trip for customer service on the web: the driver
 * as a car, the path he drove, and the start / specialist / client pins, each
 * tagged with the person's name.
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

export type LiveMapNames = {
  driver?: string | null;
  specialist?: string | null;
  client?: string | null;
};

const SVG_NS = "http://www.w3.org/2000/svg";
/** Material "directions_car" (Apache 2.0), on a 24 grid. */
const CAR_PATH =
  "M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.5 16c-.83 0-1.5-.67-1.5-1.5S5.67 13 6.5 13s1.5.67 1.5 1.5S7.33 16 6.5 16zm11 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM5 11l1.5-4.5h11L19 11H5z";
const PIN_PATH = "M12 1.5C7.86 1.5 4.5 4.86 4.5 9c0 5.6 7.5 13.5 7.5 13.5S19.5 14.6 19.5 9c0-4.14-3.36-7.5-7.5-7.5z";

function svg(path: string, size: number, fill: string, stroke?: string): SVGSVGElement {
  const el = document.createElementNS(SVG_NS, "svg");
  el.setAttribute("viewBox", "0 0 24 24");
  el.setAttribute("width", String(size));
  el.setAttribute("height", String(size));
  const shape = document.createElementNS(SVG_NS, "path");
  shape.setAttribute("d", path);
  shape.setAttribute("fill", fill);
  if (stroke) {
    shape.setAttribute("stroke", stroke);
    shape.setAttribute("stroke-width", "1.5");
  }
  el.appendChild(shape);
  return el;
}

/** The name tag above a pin. textContent only: names come from the roster and the customer. */
function nameTag(text: string, color: string): HTMLDivElement {
  const tag = document.createElement("div");
  tag.textContent = text;
  Object.assign(tag.style, {
    direction: "rtl",
    whiteSpace: "nowrap",
    maxWidth: "160px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    font: "700 12px/1.4 system-ui, -apple-system, 'Segoe UI', Tahoma, sans-serif",
    color,
    background: "#ffffff",
    border: `1.5px solid ${color}`,
    borderRadius: "999px",
    padding: "1px 8px",
    boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
  } satisfies Partial<CSSStyleDeclaration>);
  return tag;
}

/** A marker drawn in HTML, so it can carry an Arabic name and a car. */
function htmlMarkerClass(maps: any) {
  return class HtmlMarker extends maps.OverlayView {
    el: HTMLDivElement;
    tag: HTMLDivElement | null;
    position: any = null;
    constructor(el: HTMLDivElement, tag: HTMLDivElement | null, anchor: "bottom" | "center") {
      super();
      this.el = el;
      this.tag = tag;
      Object.assign(el.style, {
        position: "absolute",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "2px",
        transform: anchor === "bottom" ? "translate(-50%, -100%)" : "translate(-50%, -50%)",
        pointerEvents: "none",
      });
    }
    onAdd() {
      this.getPanes().overlayMouseTarget.appendChild(this.el);
    }
    draw() {
      const projection = this.getProjection();
      if (!projection || !this.position) {
        this.el.style.display = "none";
        return;
      }
      const point = projection.fromLatLngToDivPixel(this.position);
      this.el.style.display = "flex";
      this.el.style.left = `${point.x}px`;
      this.el.style.top = `${point.y}px`;
    }
    onRemove() {
      this.el.remove();
    }
    place(map: any, point: GeoPoint | null, name?: string | null) {
      if (this.tag) {
        this.tag.textContent = name ?? "";
        this.tag.style.display = name ? "block" : "none";
      }
      this.position = point ? new maps.LatLng(point.lat, point.lng) : null;
      if (!point) {
        this.setMap(null);
        return;
      }
      if (this.getMap() !== map) this.setMap(map);
      else this.draw();
    }
  };
}

function pinMarker(Marker: any, color: string, fallback: string) {
  const el = document.createElement("div");
  const tag = nameTag(fallback, color);
  el.append(tag, svg(PIN_PATH, 30, color, "#ffffff"));
  return new Marker(el, tag, "bottom");
}

function carMarker(Marker: any, color: string) {
  const el = document.createElement("div");
  const badge = document.createElement("div");
  Object.assign(badge.style, {
    width: "34px",
    height: "34px",
    borderRadius: "999px",
    background: color,
    border: "3px solid #ffffff",
    boxShadow: "0 1px 4px rgba(0,0,0,0.35)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
  } satisfies Partial<CSSStyleDeclaration>);
  badge.appendChild(svg(CAR_PATH, 18, "#ffffff"));
  const tag = nameTag("", color);
  // The name hangs under the car so the car itself sits on his position.
  Object.assign(tag.style, { position: "absolute", top: "36px" });
  el.append(badge, tag);
  return new Marker(el, tag, "center");
}

export function LiveGoogleMap({
  points,
  places,
  latest,
  live,
  names,
}: {
  points: TrackingPoint[];
  places: { start: GeoPoint | null; specialist: GeoPoint | null; client: GeoPoint | null };
  latest: GeoPoint | null;
  live: boolean;
  names?: LiveMapNames;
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
        const Marker = htmlMarkerClass(maps);
        mapRef.current = {
          maps,
          map,
          path: new maps.Polyline({ map, strokeColor: "#2b3aa8", strokeOpacity: 0.9, strokeWeight: 4 }),
          driver: carMarker(Marker, "#2b3aa8"),
          pins: {
            start: pinMarker(Marker, "#6b7280", "الانطلاق"),
            specialist: pinMarker(Marker, "#7c3aed", "الأخصائية"),
            client: pinMarker(Marker, "#15803d", "العميلة"),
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
    pins.start.place(map, places.start, "الانطلاق");
    pins.specialist.place(map, places.specialist, names?.specialist?.trim() || "الأخصائية");
    pins.client.place(map, places.client, names?.client?.trim() || "العميلة");
    driver.place(map, latest, names?.driver?.trim() || null);
    // Faded once the trip is over: where he was last, not where he is.
    driver.el.style.opacity = live ? "1" : "0.55";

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
  }, [state, points, places, latest, live, names?.driver, names?.specialist, names?.client]);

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
