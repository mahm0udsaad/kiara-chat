import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// «لقد ركبت مع السواق»: how long each specialist waited for the driver who
// takes her home, whose lateness that is, and what an installed app sees.

const load = (file, stubs = {}) => {
  const code = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("module", "exports", "require", code)(loaded, loaded.exports, (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`unexpected import ${name}`);
  });
  return loaded.exports;
};
const lib = load("src/lib/return-pickup.ts");

const MINUTE = 60_000;
const now = Date.now();
const ago = (minutes) => new Date(now - minutes * MINUTE).toISOString();

/** Answers every query on a table with its rows, whatever the filters. */
const adminOf = (tables) => ({
  from: (table) => {
    const query = new Proxy({}, {
      get: (_, key) => key === "then"
        ? (resolve) => resolve({ data: tables[table] ?? [], error: null })
        : () => query,
    });
    return query;
  },
});

// ------------------------------------------------------------- the rules

test("each specialist is taken home by her own return driver", () => {
  const round = { trip_type: "round_trip", driver_id: "out", return_driver_id: null, second_return_driver_id: null };
  assert.deepEqual(lib.returnRideOf(round, "first"), { driverId: "out", assignment: "outbound" });
  assert.deepEqual(lib.returnRideOf(round, "second"), { driverId: "out", assignment: "outbound" });

  const split = { ...round, second_return_driver_id: "two" };
  assert.equal(lib.returnRideOf(split, "first").driverId, "out");
  assert.deepEqual(lib.returnRideOf(split, "second"), { driverId: "two", assignment: "second_return" });

  const handedOver = { ...round, trip_type: "one_way", return_driver_id: "back" };
  assert.deepEqual(lib.returnRideOf(handedOver, "first"), { driverId: "back", assignment: "return" });
});

test("a one-way visit with no return driver has nobody to wait for", () => {
  const oneWay = { trip_type: "one_way", driver_id: "out", return_driver_id: null, second_return_driver_id: null };
  assert.equal(lib.returnRideOf(oneWay, "first"), null);
  assert.equal(lib.returnRideOf(oneWay, "second"), null);
  assert.equal(lib.returnRideOf({ ...oneWay, second_return_driver_id: "two" }, "second").driverId, "two");
});

const wait = (overrides = {}) => lib.returnWaitOf({
  specialistId: "sp", specialistName: "أمل",
  completedAt: ago(60), pickedUpAt: ago(40), allowedMinutes: 15, nowMs: now, ...overrides,
});

test("the wait runs from the end of the service, and late starts past the limit", () => {
  assert.equal(wait().waitMinutes, 20);
  assert.equal(wait().status, "late");
  assert.equal(wait({ pickedUpAt: ago(45) }).status, "on_time");
  assert.equal(wait({ pickedUpAt: ago(44) }).status, "late");
  assert.equal(wait({ completedAt: null }), null);
});

test("with no limit set a wait is shown but never called late", () => {
  const recorded = wait({ allowedMinutes: null });
  assert.equal(recorded.waitMinutes, 20);
  assert.equal(recorded.status, "recorded");
  assert.equal(lib.summarizeReturnWaits([recorded], null).late, null);
});

test("a missed tap is not recorded, never late", () => {
  assert.equal(wait({ pickedUpAt: null }).status, "waiting");
  const missed = wait({ completedAt: ago(600), pickedUpAt: null });
  assert.equal(missed.status, "missing");
  assert.equal(missed.waitMinutes, null);
  assert.deepEqual(lib.summarizeReturnWaits([missed, wait(), wait({ pickedUpAt: ago(55) })], 15), {
    recorded: 2, missing: 1, late: 1, medianWaitMinutes: 13, longestWaitMinutes: 20,
  });
});

test("the tap closes after three hours, the same limit the database enforces", () => {
  assert.equal(lib.returnPickupOpen(ago(179), null, now), true);
  assert.equal(lib.returnPickupOpen(ago(181), null, now), false);
  assert.equal(lib.returnPickupOpen(ago(10), ago(5), now), false);
  assert.equal(lib.returnPickupOpen(null, null, now), false);
  const sql = readFileSync(
    new URL("../supabase/migrations/20261219150000_specialist_return_pickup.sql", import.meta.url), "utf8");
  assert.ok(sql.includes(`interval '${lib.RETURN_PICKUP_WINDOW_MINUTES} minutes'`));
});

// ------------------------------------------------------- the driver report

async function driverReport({ order = {}, progress = {}, allowed = 15 } = {}) {
  const tables = {
    driver_orders: [{
      id: "o1", status: "sent", sent_at: ago(400), arrival_at: ago(200), duration_minutes: 60,
      customer_phone: "1", rekaz_source_id: null, merged_into_order_id: null,
      specialist_id: "amal", second_specialist_id: null, driver_id: "khaled",
      return_driver_id: null, second_return_driver_id: null, trip_type: "round_trip",
      price: null, return_price: null, second_return_price: null, district_id: null, ...order,
    }],
    field_order_progress: [{
      order_id: "o1", driver_confirmed_at: ago(260), driver_arrived_at: ago(240),
      specialist_pickup_at: ago(235), driver_client_arrived_at: ago(200),
      service_started_at: ago(195), completed_at: ago(120), driver_returned_at: ago(119), ...progress,
    }],
    specialists: [
      { id: "amal", full_name: "أمل", is_active: true },
      { id: "sara", full_name: "سارة", is_active: true },
    ],
    drivers: [
      { id: "khaled", full_name: "خالد", is_active: true },
      { id: "majed", full_name: "ماجد", is_active: true },
    ],
    punctuality_settings: { grace_minutes: 5, return_wait_minutes: allowed },
  };
  const { getOperationsReport } = load("src/lib/operations-report.ts", {
    "@/lib/supabase/admin": { getAdminSupabaseClient: () => adminOf(tables) },
    "@/lib/tenant": { KIARA_RESTAURANT_ID: "tenant" },
    "@/lib/paged-rows": { pageRowsByDay: async (from, to, run) => (await run(from, to, 0, 999)).data },
    "@/lib/punctuality-core": { isLateClassification: () => false },
    "@/lib/driver-steps": load("src/lib/driver-steps.ts", {
      "./tap-snapshot": load("src/lib/tap-snapshot.ts", {
        "./punctuality-core": load("src/lib/punctuality-core.ts"),
      }),
    }),
    // No trip GPS in these trips: every tap reads as "no position loaded".
    "@/lib/tap-locations": { tapLocationsFor: async () => new Map() },
    "@/lib/field-timings": load("src/lib/field-timings.ts"),
    "@/lib/service-timing": load("src/lib/service-timing.ts"),
    "./work-span": load("src/lib/work-span.ts"),
    "@/lib/trip-distance": load("src/lib/trip-distance.ts"),
    "@/lib/return-pickup": lib,
  });
  const day = new Date(now).toISOString().slice(0, 10);
  const report = await getOperationsReport({ from: day, to: day });
  const of = (id) => report.people.driver.find((person) => person.id === id);
  return { report, khaled: of("khaled"), majed: of("majed") };
}

test("a round trip's wait counts against the one driver", async () => {
  const { khaled, report } = await driverReport({ progress: { specialist_return_pickup_at: ago(90) } });
  assert.deepEqual(khaled.returnWait, {
    recorded: 1, missing: 0, late: 1, medianWaitMinutes: 30, longestWaitMinutes: 30,
  });
  assert.equal(report.events.driver[0].returnWaits[0].specialistName, "أمل");
});

test("two specialists with different drivers are judged apart", async () => {
  const { khaled, majed } = await driverReport({
    order: { second_specialist_id: "sara", second_return_driver_id: "majed" },
    progress: {
      specialist_return_pickup_at: ago(115),
      second_specialist_return_pickup_at: ago(80),
    },
  });
  assert.equal(khaled.returnWait.late, 0);
  assert.equal(khaled.returnWait.longestWaitMinutes, 5);
  assert.equal(majed.returnWait.late, 1);
  assert.equal(majed.returnWait.longestWaitMinutes, 40);
});

test("a handed-over return counts against the return driver, not the outbound one", async () => {
  const { khaled, majed } = await driverReport({
    order: { trip_type: "one_way", return_driver_id: "majed" },
    progress: { specialist_return_pickup_at: ago(80) },
  });
  assert.equal(khaled.returnWait.recorded, 0);
  assert.equal(majed.returnWait.late, 1);
});

test("a visit with no tap is complete, counted as before, and not late", async () => {
  const { khaled, report } = await driverReport({ progress: { completed_at: ago(195), driver_returned_at: ago(194) } });
  assert.equal(khaled.completedCount, 1);
  assert.equal(khaled.returnWait.missing, 1);
  assert.equal(khaled.returnWait.late, 0);
  assert.equal(report.events.specialist[0].completed, true);
  // The step is not one of the seven the location evidence counts.
  assert.equal(report.locationEvidence.unrecordedSteps, 7);
});

// -------------------------------------------------- what the phones receive

async function fieldOrder({ role = "specialist", rosterId = "amal", order = {}, progress = {}, migrated = true } = {}) {
  const tables = {
    driver_orders: [{
      id: "00000000-0000-4000-8000-000000000001", conversation_id: "c", status: "sent",
      arrival_at: ago(200), duration_minutes: 60, customer_phone: "1", customer_location: "x",
      specialist_id: "amal", second_specialist_id: null, driver_id: "khaled",
      return_driver_id: null, second_return_driver_id: null, trip_type: "round_trip", ...order,
    }],
    field_order_progress: [{
      order_id: "00000000-0000-4000-8000-000000000001",
      driver_confirmed_at: ago(260), driver_arrived_at: ago(240), specialist_pickup_at: ago(235),
      driver_client_arrived_at: ago(200), service_started_at: ago(195), completed_at: ago(20),
      driver_returned_at: ago(19), version: 8,
      specialist_return_pickup_at: null, second_specialist_return_pickup_at: null, ...progress,
    }],
    drivers: [{ id: "khaled", full_name: "خالد" }, { id: "majed", full_name: "ماجد" }],
  };
  if (!migrated) {
    delete tables.field_order_progress[0].specialist_return_pickup_at;
    delete tables.field_order_progress[0].second_specialist_return_pickup_at;
  }
  const commands = [];
  const staff = load("src/lib/field-staff.ts", {
    "server-only": {},
    "@/lib/supabase/admin": { getAdminSupabaseClient: () => adminOf(tables) },
    "@/lib/supabase/server": {},
    "@/lib/tenant": { KIARA_RESTAURANT_ID: "tenant" },
    "@/lib/storage-media": {},
    "@/lib/phone": { normalizePhone: () => "" },
    "@/lib/punctuality": { getOrderPunctuality: async () => null, isTripTrackingActive: async () => null },
    "@/lib/operational-commands": {
      confirmReturnPickupCommand: async (input) => { commands.push(input); return {}; },
      fieldOrderStepCommand: async () => { throw new Error("the step chain must not move"); },
    },
    "@/lib/return-pickup": lib,
  });
  const session = { kind: "field", userId: "u", accountId: "a", role, rosterId };
  const id = tables.driver_orders[0].id;
  return { staff, session, id, commands, order: await staff.getFieldOrder(session, id) };
}

test("an app without the step still sees a finished visit", async () => {
  const { order } = await fieldOrder();
  // An unknown nextAction throws in an installed app, so it must stay null.
  assert.equal(order.nextAction, null);
  assert.equal(order.canAct, false);
  assert.deepEqual(order.returnPickup, { at: null, canAct: true, driverName: "خالد" });
});

test("she can still tap after the driver has closed his trip, and only his is final", async () => {
  const { staff, session, id, commands } = await fieldOrder();
  await staff.updateFieldOrder(session, id, "confirm_return_pickup", {
    expectedVersion: 1, idempotencyKey: "k", location: null,
  });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].specialistId, "amal");
});

test("a repeated tap answers with the order instead of an error", async () => {
  const { staff, session, id, commands } = await fieldOrder({ progress: { specialist_return_pickup_at: ago(5) } });
  const order = await staff.updateFieldOrder(session, id, "confirm_return_pickup", {
    expectedVersion: 1, idempotencyKey: "k", location: null,
  });
  assert.ok(order.returnPickup.at);
  assert.equal(commands.length, 0);
});

test("the second specialist has her own tap and her own driver", async () => {
  const { order } = await fieldOrder({
    rosterId: "sara",
    order: { second_specialist_id: "sara", second_return_driver_id: "majed" },
    progress: { specialist_return_pickup_at: ago(5) },
  });
  assert.deepEqual(order.returnPickup, { at: null, canAct: true, driverName: "ماجد" });
});

test("the step is absent for drivers, one-way visits, late taps and an unmigrated database", async () => {
  assert.equal((await fieldOrder({ role: "driver", rosterId: "khaled" })).order.returnPickup, null);
  assert.equal((await fieldOrder({ order: { trip_type: "one_way" } })).order.returnPickup, null);
  assert.equal((await fieldOrder({ order: { status: "cancelled" } })).order.returnPickup, null);
  assert.equal((await fieldOrder({ progress: { completed_at: ago(190) } })).order.returnPickup, null);
  assert.equal((await fieldOrder({ migrated: false })).order.returnPickup, null);
  const { staff, session, id } = await fieldOrder({ order: { trip_type: "one_way" } });
  await assert.rejects(
    staff.updateFieldOrder(session, id, "confirm_return_pickup", { expectedVersion: 1, idempotencyKey: "k", location: null }),
    /غير متاحة/,
  );
});

test("before the service ends the step is announced but cannot be tapped", async () => {
  const { order } = await fieldOrder({ progress: { completed_at: null, driver_returned_at: null } });
  assert.equal(order.nextAction, "complete_order");
  assert.deepEqual(order.returnPickup, { at: null, canAct: false, driverName: "خالد" });
});

test("the office order screen names the same return driver as the server", () => {
  const { returnPickupsOf } = load("apps/mobile/lib/execution.ts", {
    "@/lib/dates": { durationLabel: String, formatters: {} },
    "@/lib/arabic": {},
  });
  const names = { khaled: "خالد", majed: "ماجد", huda: "هدى" };
  for (const trip_type of ["round_trip", "one_way"]) {
    for (const return_driver_id of [null, "majed"]) {
      for (const second_return_driver_id of [null, "huda"]) {
        const order = {
          trip_type, driver_id: "khaled", driver_name: "خالد",
          return_driver_id, return_driver_name: names[return_driver_id],
          second_return_driver_id, second_return_driver_name: names[second_return_driver_id],
          specialist_id: "amal", specialist_name: "أمل",
          second_specialist_id: "sara", second_specialist_name: "سارة",
          field_progress: {
            completedAt: ago(60), specialistReturnPickupAt: ago(35), secondSpecialistReturnPickupAt: null,
          },
        };
        const expected = ["first", "second"]
          .map((slot) => lib.returnRideOf(order, slot))
          .filter(Boolean)
          .map((ride) => names[ride.driverId]);
        assert.deepEqual(returnPickupsOf(order).map((ride) => ride.driverName), expected);
      }
    }
  }
  const base = { trip_type: "round_trip", driver_id: "khaled", specialist_id: "amal" };
  const [ride] = returnPickupsOf({ ...base, field_progress: { completedAt: ago(60), specialistReturnPickupAt: ago(35) } });
  assert.equal(ride.waitMinutes, 25);
  // An older server sends no such field: nothing is shown as missing.
  assert.deepEqual(returnPickupsOf({ ...base, field_progress: { completedAt: ago(60) } }), []);
});
