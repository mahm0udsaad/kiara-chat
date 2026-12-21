/**
 * Where a driver's phone was when he tapped a step, and how far that was from
 * where the step says he is.
 *
 * Nothing here asks the phone for a position at tap time: that is what broke
 * the steps in September. The position comes from the trip GPS stream the
 * phone already sends every ~20 s while a trip is on, matched to the tap by
 * time. On production (Dec 2026) 94% of taps on GPS trips have a fix within a
 * minute; the median gap is 7 s.
 *
 * The distance is a straight line from the fix to the pin. That is the honest
 * measure of "was he at the door": a road distance answers how far he still
 * had to drive, which is a different question.
 */
import { metresBetween, type Point } from "./punctuality-core";

/** A fix further than this from the tap, either side, says nothing about the tap. */
export const TAP_FIX_WINDOW_SECONDS = 180;
/**
 * Past this distance (after allowing for the fix's own accuracy) a tap reads
 * as made away from the place. My default, not an owner rule: wide enough for
 * a compound gate or a wrong-side-of-the-road pin, narrow enough to catch a
 * tap made a district away.
 */
export const TAP_FAR_METRES = 300;

export type TapFix = {
  lat: number;
  lng: number;
  accuracyMetres: number | null;
  capturedAt: string;
};

export type TapSnapshotStatus =
  /** A fix near the tap exists. */
  | "located"
  /** The trip sent no GPS at all (driver did not allow location, or tracking off). */
  | "no_gps"
  /** The trip has GPS, but none within the window around the tap. */
  | "no_fix_near_tap";

export type TapSnapshot = {
  status: TapSnapshotStatus;
  fix: (TapFix & {
    /** Negative when the fix came before the tap. */
    secondsFromTap: number;
  }) | null;
  /** Where the step says he is; null when that place has no pin. */
  target: Point | null;
  /** Straight line from the fix to the target, metres; null without both. */
  distanceMetres: number | null;
  /** Distance minus the fix's accuracy exceeds TAP_FAR_METRES; null without a distance. */
  far: boolean | null;
};

/**
 * `fixes` may be in any order and may include other moments of the same trip;
 * only the one nearest the tap in time is used.
 */
export function tapSnapshot(input: {
  tapAt: string;
  fixes: readonly TapFix[];
  target: Point | null;
  windowSeconds?: number;
  farMetres?: number;
}): TapSnapshot {
  const windowSeconds = input.windowSeconds ?? TAP_FIX_WINDOW_SECONDS;
  const farMetres = input.farMetres ?? TAP_FAR_METRES;
  const target = input.target;
  const empty = (status: TapSnapshotStatus): TapSnapshot => ({
    status,
    fix: null,
    target,
    distanceMetres: null,
    far: null,
  });

  const tapMs = Date.parse(input.tapAt);
  if (!input.fixes.length) return empty("no_gps");
  if (!Number.isFinite(tapMs)) return empty("no_fix_near_tap");

  let best: { fix: TapFix; gapMs: number } | null = null;
  for (const fix of input.fixes) {
    const atMs = Date.parse(fix.capturedAt);
    if (!Number.isFinite(atMs) || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) continue;
    const gapMs = atMs - tapMs;
    if (Math.abs(gapMs) > windowSeconds * 1000) continue;
    // Nearest in time; on a tie the earlier fix, which is where he stood
    // when he pressed rather than where he went next.
    if (!best || Math.abs(gapMs) < Math.abs(best.gapMs) ||
      (Math.abs(gapMs) === Math.abs(best.gapMs) && gapMs < best.gapMs)) {
      best = { fix, gapMs };
    }
  }
  if (!best) return empty("no_fix_near_tap");

  const fix = { ...best.fix, secondsFromTap: Math.round(best.gapMs / 1000) };
  if (!target) return { status: "located", fix, target: null, distanceMetres: null, far: null };
  const distanceMetres = metresBetween({ lat: fix.lat, lng: fix.lng }, target);
  const slack = fix.accuracyMetres != null && Number.isFinite(fix.accuracyMetres)
    ? Math.max(0, fix.accuracyMetres)
    : 0;
  return {
    status: "located",
    fix,
    target,
    distanceMetres,
    far: distanceMetres - slack > farMetres,
  };
}

export type TapLocationSummary = {
  /** Taps with a fix near them. */
  located: number;
  /** Of those with a target pin, how many were made far from it. */
  far: number;
  /** Taps with no usable fix (no GPS on the trip, or none near the tap). */
  unknown: number;
  /** Median straight-line distance of the located taps that had a pin; null when none. */
  medianMetres: number | null;
};

export function summarizeTapLocations(snapshots: readonly (TapSnapshot | null | undefined)[]): TapLocationSummary {
  const taken = snapshots.filter((value): value is TapSnapshot => Boolean(value));
  const distances = taken
    .flatMap((value) => (value.distanceMetres == null ? [] : [value.distanceMetres]))
    .sort((a, b) => a - b);
  const middle = distances.length >> 1;
  return {
    located: taken.filter((value) => value.status === "located").length,
    far: taken.filter((value) => value.far === true).length,
    unknown: taken.filter((value) => value.status !== "located").length,
    medianMetres: !distances.length
      ? null
      : distances.length % 2
        ? distances[middle]!
        : Math.round((distances[middle - 1]! + distances[middle]!) / 2),
  };
}
