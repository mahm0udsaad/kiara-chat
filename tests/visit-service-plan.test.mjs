import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(file) {
  const code = ts.transpileModule(readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("module", "exports", code)(loaded, loaded.exports);
  return loaded.exports;
}
const { arrivalNotice, isSamePerson, planServiceOwners, reconcileVisit } = load("visit-service-plan.ts");
const { latinName, localServiceName, serviceNameKey } = load("service-name-glossary.ts");

const arrivalAt = "2026-12-28T13:00:00Z";
const saved = (over = {}) => ({
  id: "row-1", sourceId: "1", name: "لون فرنسي يد  🍃", minutes: 20, startsAt: arrivalAt, ...over,
});
const live = (over = {}) => ({
  sourceId: "1", name: "لون فرنسي يد  🍃", minutes: 20, startsAt: "2026-12-28T13:00:00+00:00",
  status: "Confirmed", removed: false, providers: ["روز"], ...over,
});
const mira = { id: "m", name: "ميرا" };
const sila = { id: "s", name: "سيلا" };
const gigi = { id: "g", name: "لاجيجي" };
const ais = { id: "a", name: "ايس" };

test("an unchanged visit has nothing to report", () => {
  assert.deepEqual(reconcileVisit({ arrivalAt, saved: [saved()], live: [live()], unclaimed: [] }), {
    update: [], remove: [], missing: [], notices: [],
  });
});

test("a booking added after the order was raised is offered, not added (28 Dec)", () => {
  const plan = reconcileVisit({
    arrivalAt, saved: [saved()], live: [live()],
    unclaimed: [live({ sourceId: "2", name: "تشقير وصبغة", startsAt: "2026-12-28T15:20:00Z" })],
  });
  assert.deepEqual(plan.missing.map((service) => service.name), ["تشقير وصبغة"]);
  assert.deepEqual(plan.update, []);
});

test("unconfirmed, cancelled and finished bookings are not offered", () => {
  const plan = reconcileVisit({
    arrivalAt, saved: [saved()], live: [live()],
    unclaimed: ["Pending", "Cancelled", "Done"].map((status, i) => live({ sourceId: `x${i}`, status })),
  });
  assert.deepEqual(plan.missing, []);
});

test("a changed duration follows Rekaz and is reported (29 Dec, 60 → 86)", () => {
  const plan = reconcileVisit({
    arrivalAt, saved: [saved({ minutes: 60 })], live: [live({ minutes: 86 })], unclaimed: [],
  });
  assert.equal(plan.update[0].minutes, 86);
  assert.match(plan.notices[0], /60 إلى 86/);
});

test("a cancelled service leaves the list; a wholly cancelled visit is only flagged", () => {
  const two = [saved(), saved({ id: "row-2", sourceId: "2" })];
  const one = reconcileVisit({
    arrivalAt, saved: two, live: [live(), live({ sourceId: "2", status: "Cancelled" })], unclaimed: [],
  });
  assert.deepEqual(one.remove.map((service) => service.id), ["row-2"]);
  const all = reconcileVisit({
    arrivalAt, saved: two,
    live: [live({ status: "Cancelled" }), live({ sourceId: "2", removed: true })], unclaimed: [],
  });
  assert.deepEqual(all.remove, []);
  assert.equal(all.notices.length, 1);
});

test("a visit crossing midnight keeps its later service; another day does not", () => {
  const two = [saved(), saved({ id: "row-2", sourceId: "2" })];
  const run = (startsAt) => reconcileVisit({
    arrivalAt: "2026-12-28T20:30:00Z", saved: two,
    live: [live({ startsAt: "2026-12-28T20:30:00Z" }), live({ sourceId: "2", startsAt })], unclaimed: [],
  });
  assert.equal(run("2026-12-28T21:30:00Z").remove.length, 0);
  assert.equal(run("2026-12-30T21:30:00Z").remove.length, 1);
});

test("hand-added services are left alone", () => {
  const plan = reconcileVisit({ arrivalAt, saved: [saved({ sourceId: null })], live: [], unclaimed: [] });
  assert.deepEqual([plan.update, plan.remove, plan.notices], [[], [], []]);
});

test("Rekaz's «جي جي» is the roster's «لاجيجي», and no one else", () => {
  assert.ok(isSamePerson("جي جي", "لاجيجي"));
  assert.ok(isSamePerson("أنيسه", "انيسة"));
  assert.ok(!isSamePerson("روز", "ايس"));
  assert.ok(!isSamePerson("ميرا", "سيلا"));
});

test("two teams on separate orders: each message says whose service is whose (27 Dec)", () => {
  const services = [
    saved({ name: "مساج سقنتشر 3 فـ 1 🍃", providers: ["سيلا"] }),
    saved({ name: "بديكير ومناكيـر vip", providers: ["ميرا"] }),
  ];
  for (const solo of [mira, sila]) {
    const { owned, notices } = planServiceOwners(services, [solo]);
    assert.deepEqual(owned.map((entry) => entry.owners), [["سيلا"], ["ميرا"]]);
    assert.equal(notices.length, 1);
  }
});

test("a lone specialist with her own bookings gets no names", () => {
  const { owned, notices } = planServiceOwners([saved({ providers: ["جي جي"] })], [gigi]);
  assert.deepEqual([owned[0].owners, notices], [[], []]);
});

test("covering for a colleague is flagged without naming the absent one", () => {
  const { owned, notices } = planServiceOwners([saved({ providers: ["ايس"] })], [sila]);
  assert.deepEqual(owned[0].owners, []);
  assert.equal(notices.length, 1);
});

test("a couple's package names both specialists (26 Dec)", () => {
  const { owned } = planServiceOwners(
    [saved({ providers: ["ميرا", "جي جي"], assignedSpecialistId: "m" })], [mira, gigi],
  );
  assert.deepEqual(owned[0], { owners: ["ميرا", "لاجيجي"], shared: true });
});

test("a split that disagrees with Rekaz is kept but flagged (26 Dec)", () => {
  const { owned, notices } = planServiceOwners([
    saved({ providers: ["جي جي"], assignedSpecialistId: "a" }),
    saved({ providers: ["ايس"], assignedSpecialistId: "a" }),
  ], [gigi, ais]);
  assert.deepEqual(owned.map((entry) => entry.owners), [["ايس"], ["ايس"]]);
  assert.equal(notices.length, 1);
});

test("without a chosen split the names come from Rekaz", () => {
  const { owned, notices } = planServiceOwners(
    [saved({ providers: ["جي جي"] }), saved({ providers: ["ايس"] })], [gigi, ais],
  );
  assert.deepEqual(owned.map((entry) => entry.owners), [["لاجيجي"], ["ايس"]]);
  assert.deepEqual(notices, []);
});

test("arrival is flagged only from 15 minutes apart", () => {
  const at = (startsAt) => arrivalNotice(arrivalAt, [saved({ startsAt })], (iso) => iso);
  assert.equal(at("2026-12-28T13:10:00Z"), null);
  assert.match(at("2026-12-28T13:30:00Z"), /13:30/);
});

test("service names match whatever spelling Rekaz uses", () => {
  assert.equal(localServiceName("بديكير اليد  🍃 Manicure", "am"), "ማኒኪዩር (እጅ)");
  assert.equal(localServiceName("- حف حواجب بالخيط - 🍃", "id"), "Rapikan alis dengan benang");
  assert.equal(localServiceName("تنظيـف الحواجب بالفيــت 🍃", "en"), "Eyebrow clean-up with Veet");
  assert.equal(localServiceName("خدمة جديدة", "en"), null);
  assert.equal(latinName("عبدالفتاح"), "Abdel Fattah");
});

test("no two services share a key, and no translation is blank or Arabic", () => {
  const source = readFileSync(new URL("../src/lib/service-name-glossary.ts", import.meta.url), "utf8");
  const rows = [...source.matchAll(/^  (\["[^\n]+\]),$/gm)].map((match) => JSON.parse(match[1]));
  assert.ok(rows.length > 100);
  const keys = rows.map((row) => serviceNameKey(row[0]));
  assert.deepEqual(keys.filter((key, i) => keys.indexOf(key) !== i), []);
  for (const row of rows) {
    assert.equal(row.length, 6, row[0]);
    for (const text of row.slice(1)) assert.ok(text && !/[\u0621-\u064A]/.test(text), row[0]);
  }
});
