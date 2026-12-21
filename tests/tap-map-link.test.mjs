import { describe, expect, mock, test } from "bun:test";

// The link helpers live in a server-only module; stub what it pulls in.
mock.module("server-only", () => ({}));
mock.module("@/lib/supabase/admin", () => ({ getAdminSupabaseClient: () => { throw new Error("no db in tests"); } }));
mock.module("@/lib/punctuality", () => ({ clientPointOf: async () => null }));
process.env.MAPS_LINK_SECRET = "test-secret";

const { signedTapMapPath, verifyTapMapLink, TAP_MAP_ROUTE } = await import("../src/lib/tap-locations.ts");
const { parseGoogleDuration, staticTapMapUrl } = await import("../src/lib/google-maps.ts");

const paramsOf = (path) => new URL(path, "https://example.test").searchParams;

describe("signed tap map links", () => {
  test("a fresh link verifies to its order and step", () => {
    const path = signedTapMapPath("order-1", "client");
    expect(path.startsWith(`${TAP_MAP_ROUTE}?`)).toBe(true);
    expect(verifyTapMapLink(paramsOf(path))).toEqual({ orderId: "order-1", step: "client" });
  });

  test("changing the order or the step breaks the signature", () => {
    const params = paramsOf(signedTapMapPath("order-1", "client"));
    params.set("o", "order-2");
    expect(verifyTapMapLink(params)).toBeNull();
    const again = paramsOf(signedTapMapPath("order-1", "client"));
    again.set("s", "specialist");
    expect(verifyTapMapLink(again)).toBeNull();
  });

  test("an expired link is refused", () => {
    const path = signedTapMapPath("order-1", "client", Date.now() - 8 * 24 * 60 * 60 * 1000);
    expect(verifyTapMapLink(paramsOf(path))).toBeNull();
  });

  test("garbage is refused", () => {
    expect(verifyTapMapLink(new URLSearchParams("o=x&s=client&e=9999999999&g=nope"))).toBeNull();
    expect(verifyTapMapLink(new URLSearchParams(""))).toBeNull();
  });
});

describe("google maps helpers", () => {
  test("reads Google's duration format", () => {
    expect(parseGoogleDuration("754s")).toBe(754);
    expect(parseGoogleDuration("12.6s")).toBe(13);
    expect(Number.isNaN(parseGoogleDuration("PT5M"))).toBe(true);
    expect(Number.isNaN(parseGoogleDuration(undefined))).toBe(true);
  });

  test("no key means no picture, and the key never appears otherwise", () => {
    delete process.env.GOOGLE_MAPS_SERVER_KEY;
    expect(staticTapMapUrl({ driver: { lat: 24.7, lng: 46.7 }, target: null })).toBeNull();
    process.env.GOOGLE_MAPS_SERVER_KEY = "k";
    const url = staticTapMapUrl({ driver: { lat: 24.7, lng: 46.7 }, target: { lat: 24.71, lng: 46.7 } });
    expect(url).toContain("markers=color%3Ared%7Clabel%3AD%7C24.700000%2C46.700000");
    expect(url).toContain("path=");
    process.env.GOOGLE_STATIC_MAPS = "off";
    expect(staticTapMapUrl({ driver: { lat: 24.7, lng: 46.7 }, target: null })).toBeNull();
    delete process.env.GOOGLE_STATIC_MAPS;
    delete process.env.GOOGLE_MAPS_SERVER_KEY;
  });
});
