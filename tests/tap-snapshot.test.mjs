import { describe, expect, test } from "bun:test";

import {
  summarizeTapLocations,
  TAP_FAR_METRES,
  tapSnapshot,
} from "../src/lib/tap-snapshot.ts";

const tap = "2026-12-21T15:00:00.000Z";
const at = (seconds) => new Date(Date.parse(tap) + seconds * 1000).toISOString();
// Riyadh, roughly: 0.001° of latitude is ~111 m.
const client = { lat: 24.7, lng: 46.7 };
const fix = (seconds, dLat = 0, accuracyMetres = 10) => ({
  lat: client.lat + dLat,
  lng: client.lng,
  accuracyMetres,
  capturedAt: at(seconds),
});

describe("tapSnapshot", () => {
  test("no fixes on the trip at all is no_gps", () => {
    const value = tapSnapshot({ tapAt: tap, fixes: [], target: client });
    expect(value.status).toBe("no_gps");
    expect(value.distanceMetres).toBeNull();
    expect(value.target).toEqual(client);
  });

  test("fixes only outside the window are no_fix_near_tap", () => {
    const value = tapSnapshot({ tapAt: tap, fixes: [fix(-600), fix(400)], target: client });
    expect(value.status).toBe("no_fix_near_tap");
    expect(value.fix).toBeNull();
  });

  test("picks the fix nearest the tap, either side", () => {
    const value = tapSnapshot({
      tapAt: tap,
      fixes: [fix(-90, 0.01), fix(12, 0.0005), fix(-40, 0.002)],
      target: client,
    });
    expect(value.fix?.secondsFromTap).toBe(12);
    expect(value.distanceMetres).toBeGreaterThan(50);
    expect(value.distanceMetres).toBeLessThan(60);
    expect(value.far).toBe(false);
  });

  test("on an equal gap the earlier fix wins", () => {
    const value = tapSnapshot({ tapAt: tap, fixes: [fix(10, 0.02), fix(-10, 0)], target: client });
    expect(value.fix?.secondsFromTap).toBe(-10);
    expect(value.distanceMetres).toBe(0);
  });

  test("a tap made a few km away is far", () => {
    const value = tapSnapshot({ tapAt: tap, fixes: [fix(-5, 0.013)], target: client });
    expect(value.distanceMetres).toBeGreaterThan(1400);
    expect(value.far).toBe(true);
  });

  test("a poor fix gets its accuracy as slack before it counts as far", () => {
    // ~333 m away, but the phone only knew its spot to within 80 m.
    const loose = tapSnapshot({ tapAt: tap, fixes: [fix(0, 0.003, 80)], target: client });
    expect(loose.distanceMetres).toBeGreaterThan(TAP_FAR_METRES);
    expect(loose.far).toBe(false);
    const sharp = tapSnapshot({ tapAt: tap, fixes: [fix(0, 0.003, 5)], target: client });
    expect(sharp.far).toBe(true);
  });

  test("located with no pin keeps the position but no distance", () => {
    const value = tapSnapshot({ tapAt: tap, fixes: [fix(3)], target: null });
    expect(value.status).toBe("located");
    expect(value.fix).not.toBeNull();
    expect(value.distanceMetres).toBeNull();
    expect(value.far).toBeNull();
  });

  test("ignores fixes with broken times or coordinates", () => {
    const value = tapSnapshot({
      tapAt: tap,
      fixes: [{ lat: NaN, lng: 46.7, accuracyMetres: 5, capturedAt: at(1) }, { ...fix(2), capturedAt: "nope" }],
      target: client,
    });
    expect(value.status).toBe("no_fix_near_tap");
  });
});

describe("summarizeTapLocations", () => {
  test("counts located, far and unknown, with the median distance", () => {
    const summary = summarizeTapLocations([
      tapSnapshot({ tapAt: tap, fixes: [fix(0, 0)], target: client }),
      tapSnapshot({ tapAt: tap, fixes: [fix(0, 0.013)], target: client }),
      tapSnapshot({ tapAt: tap, fixes: [fix(0, 0.001)], target: client }),
      tapSnapshot({ tapAt: tap, fixes: [], target: client }),
      null,
    ]);
    expect(summary.located).toBe(3);
    expect(summary.far).toBe(1);
    expect(summary.unknown).toBe(1);
    expect(summary.medianMetres).toBeGreaterThan(100);
    expect(summary.medianMetres).toBeLessThan(120);
  });

  test("nothing located has no median", () => {
    expect(summarizeTapLocations([]).medianMetres).toBeNull();
  });
});
