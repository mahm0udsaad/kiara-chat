import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// «رجعت للأخصائية»: the return driver's tap when he is back at the customer's
// door to take the specialist home. Beside the chain, like her ride-home tap.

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

test("the tap opens with the service and closes three hours after it ends", () => {
  assert.equal(lib.returnArrivalOpen(null, null, null, now), false);
  assert.equal(lib.returnArrivalOpen(ago(30), null, null, now), true);
  assert.equal(lib.returnArrivalOpen(ago(13 * 60), null, null, now), false);
  assert.equal(lib.returnArrivalOpen(ago(300), ago(179), null, now), true);
  assert.equal(lib.returnArrivalOpen(ago(300), ago(181), null, now), false);
  assert.equal(lib.returnArrivalOpen(ago(30), null, ago(5), now), false);
  const sql = readFileSync(
    new URL("../supabase/migrations/20261221120000_driver_return_arrival.sql", import.meta.url), "utf8");
  assert.ok(sql.includes(`interval '${lib.RETURN_PICKUP_WINDOW_MINUTES} minutes'`));
  assert.ok(sql.includes(`interval '${lib.RETURN_ARRIVAL_OPEN_SERVICE_HOURS} hours'`));
});

async function fieldOrder({ role = "driver", rosterId = "khaled", order = {}, progress = {}, migrated = true } = {}) {
  const tables = {
    driver_orders: [{
      id: "00000000-0000-4000-8000-000000000001", conversation_id: "c", status: "sent",
      arrival_at: ago(120), duration_minutes: 60, customer_phone: "1", customer_location: "x",
      specialist_id: "amal", second_specialist_id: null, driver_id: "khaled",
      return_driver_id: null, second_return_driver_id: null, trip_type: "round_trip", ...order,
    }],
    field_order_progress: [{
      order_id: "00000000-0000-4000-8000-000000000001",
      driver_confirmed_at: ago(180), driver_arrived_at: ago(160), specialist_pickup_at: ago(155),
      driver_client_arrived_at: ago(125), service_started_at: ago(120), completed_at: null,
      driver_returned_at: null, version: 6,
      specialist_return_pickup_at: null, second_specialist_return_pickup_at: null,
      driver_return_arrived_at: null, second_driver_return_arrived_at: null, ...progress,
    }],
    specialists: [{ id: "amal", full_name: "أمل" }, { id: "sara", full_name: "سارة" }],
    drivers: [{ id: "khaled", full_name: "خالد" }, { id: "majed", full_name: "ماجد" }],
  };
  if (!migrated) {
    delete tables.field_order_progress[0].driver_return_arrived_at;
    delete tables.field_order_progress[0].second_driver_return_arrived_at;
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
      confirmReturnArrivalCommand: async (input) => { commands.push(input); return {}; },
      confirmReturnPickupCommand: async () => { throw new Error("not her tap"); },
      fieldOrderStepCommand: async () => { throw new Error("the step chain must not move"); },
    },
    "@/lib/return-pickup": lib,
  });
  const session = { kind: "field", userId: "u", accountId: "a", role, rosterId };
  const id = tables.driver_orders[0].id;
  return { staff, session, id, commands, order: await staff.getFieldOrder(session, id) };
}

test("during the service the return driver can tap, and the chain is untouched", async () => {
  const { order } = await fieldOrder();
  assert.deepEqual(order.returnArrival, { at: null, canAct: true, specialistNames: ["أمل"] });
  // What an installed app reads stays exactly as before.
  assert.equal(order.nextAction, "driver_return");
  assert.equal(order.canAct, false);
});

test("the tap goes to its own command, and a repeat answers with the order", async () => {
  const { staff, session, id, commands } = await fieldOrder();
  await staff.updateFieldOrder(session, id, "confirm_return_arrival", {
    expectedVersion: 1, idempotencyKey: "k", location: null,
  });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].driverId, "khaled");

  const repeat = await fieldOrder({ progress: { driver_return_arrived_at: ago(3) } });
  const order = await repeat.staff.updateFieldOrder(repeat.session, repeat.id, "confirm_return_arrival", {
    expectedVersion: 1, idempotencyKey: "k", location: null,
  });
  assert.ok(order.returnArrival.at);
  assert.equal(repeat.commands.length, 0);
});

test("only whoever takes her home gets it", async () => {
  const handed = { return_driver_id: "majed" };
  assert.equal((await fieldOrder({ order: handed })).order.returnArrival, null);
  assert.deepEqual((await fieldOrder({ rosterId: "majed", order: handed })).order.returnArrival.specialistNames, ["أمل"]);
  // One driver taking both home taps once for both.
  const both = await fieldOrder({ order: { second_specialist_id: "sara" } });
  assert.deepEqual(both.order.returnArrival.specialistNames, ["أمل", "سارة"]);
  const split = { second_specialist_id: "sara", second_return_driver_id: "majed" };
  assert.deepEqual((await fieldOrder({ rosterId: "majed", order: split })).order.returnArrival.specialistNames, ["سارة"]);
});

test("absent before the service, for specialists, one-way visits, closed trips and an unmigrated database", async () => {
  assert.equal((await fieldOrder({ progress: { service_started_at: null, driver_client_arrived_at: null } })).order.returnArrival.canAct, false);
  assert.equal((await fieldOrder({ role: "specialist", rosterId: "amal" })).order.returnArrival, null);
  assert.equal((await fieldOrder({ order: { trip_type: "one_way" } })).order.returnArrival, null);
  assert.equal((await fieldOrder({ migrated: false })).order.returnArrival, null);
  const closed = await fieldOrder({ progress: { completed_at: ago(10), driver_returned_at: ago(9) } });
  assert.equal(closed.order.returnArrival.canAct, false);
  await assert.rejects(
    closed.staff.updateFieldOrder(closed.session, closed.id, "confirm_return_arrival", {
      expectedVersion: 1, idempotencyKey: "k", location: null,
    }),
    /غير متاحة/,
  );
});

test("the office timeline puts both ride-home taps after the service, by name", () => {
  const { returnTimelineStepsOf } = load("apps/mobile/lib/execution.ts", {
    "@/lib/dates": { durationLabel: String, formatters: {} },
    "@/lib/arabic": {},
  });
  const base = {
    trip_type: "round_trip", driver_id: "khaled", driver_name: "خالد",
    return_driver_id: null, second_return_driver_id: null,
    specialist_id: "amal", specialist_name: "أمل",
  };
  const progress = {
    serviceStartedAt: ago(90), completedAt: null,
    driverReturnArrivedAt: ago(10), specialistReturnPickupAt: null,
  };
  assert.deepEqual(
    returnTimelineStepsOf({ ...base, field_progress: progress }).map(({ label, ownerName, at }) => [label, ownerName, Boolean(at)]),
    [["رجعت للأخصائية", "خالد", true], ["ركبت مع السائق للرجوع", "أمل", false]],
  );
  // Two specialists, one driver: his arrival once, her tap each.
  const two = returnTimelineStepsOf({
    ...base, second_specialist_id: "sara", second_specialist_name: "سارة",
    field_progress: { ...progress, secondDriverReturnArrivedAt: ago(10), secondSpecialistReturnPickupAt: null },
  });
  assert.deepEqual(two.map((row) => row.label), [
    "رجعت للأخصائية", "ركبت مع السائق للرجوع (أمل)", "ركبت مع السائق للرجوع (سارة)",
  ]);
  // Before the service, and from an older server, nothing is shown.
  assert.deepEqual(returnTimelineStepsOf({ ...base, field_progress: { ...progress, serviceStartedAt: null } }), []);
  assert.deepEqual(returnTimelineStepsOf({ ...base, field_progress: { serviceStartedAt: ago(5) } }), []);
});
