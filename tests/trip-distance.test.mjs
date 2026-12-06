import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const code = ts.transpileModule(
  readFileSync(new URL("../src/lib/trip-distance.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const mod = { exports: {} };
new Function("module", "exports", code)(mod, mod.exports);
const { districtKm, legKm, summarizeDriverDistance } = mod.exports;

test("reads the kilometres from every band name in production", () => {
  assert.equal(districtKm("5كيلو"), 5);
  assert.equal(districtKm("30 كيلو"), 30);
  assert.equal(districtKm("50كيلو"), 50);
  assert.equal(districtKm("الشرفه البعيده 25 k"), 25);
  assert.equal(districtKm("الغويلا البعيده 30 كيلو"), 30);
  assert.equal(districtKm("١٥ كم"), 15);
});

test("a named district with no number has no distance", () => {
  assert.equal(districtKm("الاثايبه"), null);
  assert.equal(districtKm("زوار وادعه"), null);
  assert.equal(districtKm(null), null);
});

test("kilometres follow the fare: round trip by one driver is twice the band", () => {
  assert.equal(legKm(10, "round_trip", "outbound"), 20);
  assert.equal(legKm(10, "one_way", "outbound"), 10);
  assert.equal(legKm(10, "one_way", "return"), 10);
  assert.equal(legKm(null, "round_trip", "outbound"), null);
});

test("a driver's total counts trips with no band instead of guessing them", () => {
  assert.deepEqual(
    summarizeDriverDistance([
      { tripKm: 20, completed: true },
      { tripKm: 8, completed: false },
      { tripKm: null, completed: true },
    ]),
    { km: 28, completedKm: 20, unmeasuredTrips: 1 },
  );
});
