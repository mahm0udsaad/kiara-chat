import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Two customers in one house: two bookings, one driver trip. The second
// booking's order stays live, pointing at the visit that carries it.

const load = (file, stubs) => {
  const code = ts.transpileModule(readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("module", "exports", "require", code)(loaded, loaded.exports, (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`unexpected import ${name}`);
  });
  return loaded.exports;
};

const reservation = (id, orderId, arrivalAt, durationMinutes, amount) => ({
  source_id: id, source_order_id: orderId, arrival_at: arrivalAt, status: "Confirmed", removed_at: null,
  payload: { arrivalAt, durationMinutes, amount, providers: ["أنيسه"], service: "مساج" },
});
const order = (id, extra) => ({
  id, conversation_id: `conv-${id}`, customer_phone: id, specialist_id: "sp", second_specialist_id: null,
  driver_id: null, return_driver_id: null, second_return_driver_id: null,
  trip_type: "round_trip", price: null, return_price: null, second_return_price: null,
  status: "pending", sent_at: null, updated_at: null, updated_by: null, merged_into_order_id: null, ...extra,
});

async function report({ outcome = "done", joined = true, splitReturn = false } = {}) {
  const tables = {
    rekaz_reservations: [
      reservation("r1", "o1", "2026-11-30T13:30:00Z", 60, 200),
      reservation("r2", "o2", "2026-11-30T15:15:00Z", 60, 150),
      reservation("r3", "o2", "2026-11-30T16:15:00Z", 60, 150),
    ],
    driver_orders: [
      order("host", {
        driver_id: "drv", second_specialist_id: splitReturn ? "sp-2" : null,
        second_return_driver_id: splitReturn ? "drv-2" : null,
        price: splitReturn ? 50 : 25, second_return_price: splitReturn ? 25 : null,
        status: "sent", sent_at: "2026-11-30T10:41:00Z",
        arrival_at: "2026-11-30T13:30:00Z", duration_minutes: 180, rekaz_source_id: "r1",
      }),
      order("guest", {
        arrival_at: "2026-11-30T15:15:00Z", duration_minutes: 120, rekaz_source_id: "r2",
        merged_into_order_id: joined ? "host" : null,
      }),
    ],
    field_order_progress: [{
      order_id: "host", service_started_at: "2026-11-30T13:30:00Z", completed_at: "2026-11-30T16:30:00Z",
      completion_outcome: outcome, completion_note: null,
    }],
    drivers: [
      { id: "drv", full_name: "أحمد" },
      { id: "drv-2", full_name: "طه" },
    ],
  };
  const admin = {
    from: (table) => {
      const query = new Proxy({}, {
        get: (_, key) => key === "then"
          ? (resolve) => resolve({ data: tables[table] ?? [], error: null })
          : () => query,
      });
      return query;
    },
  };
  const { getOrdersReport } = load("orders-report.ts", {
    "server-only": {},
    "@/lib/supabase/admin": { getAdminSupabaseClient: () => admin },
    "@/lib/tenant": { KIARA_RESTAURANT_ID: "tenant" },
    "@/lib/paged-rows": {
      pageRowsByDay: async (from, to, run) => (await run(from, to, 0, 999)).data,
      rowsByIdChunks: async (ids, run) => (ids.length ? (await run(ids)).data : []),
    },
    "@/lib/operations-report": { OPERATIONS_TIME_ZONE: "Asia/Riyadh", validateOperationsReportInput: (x) => x },
    "@/lib/service-timing": load("service-timing.ts", {}),
  });
  return getOrdersReport({ from: "2026-11-30", to: "2026-11-30" });
}

test("a joined booking keeps its revenue and is not cancelled", async () => {
  const { totals, cancelledOrders } = await report();
  assert.equal(totals.serviceRevenue, 500);
  assert.equal(totals.cancelled, 0);
  assert.equal(cancelledOrders.length, 0);
});

test("the driver is counted and paid for one trip", async () => {
  const { driverSettlements, totals } = await report();
  assert.equal(driverSettlements.length, 1);
  assert.equal(driverSettlements[0].orders, 1);
  assert.equal(driverSettlements[0].totalTripCost, 25);
  assert.equal(totals.missingTripCosts, 0);
});

test("a second specialist can return with another driver without downgrading the outbound driver's round trip", async () => {
  const { driverSettlements, totals } = await report({ splitReturn: true });
  assert.deepEqual(
    driverSettlements.map((row) => [row.driverName, row.totalTripCost]),
    [["أحمد", 50], ["طه", 25]],
  );
  assert.equal(totals.tripCosts, 75);
  assert.equal(totals.missingTripCosts, 0);
});

test("the joined services' time is not an overrun for the specialist", async () => {
  assert.equal((await report()).totals.serviceOverruns, 0);
  assert.equal((await report({ joined: false })).totals.serviceOverruns, 1);
});

test("the joined booking finishes with its visit, but does not inherit «not done»", async () => {
  assert.equal((await report()).totals.completed, 2);
  const notDone = (await report({ outcome: "not_done" })).totals;
  assert.equal(notDone.notDone, 1);
  assert.equal(notDone.completed, 0);
});
