import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// A specialist's working day: first service start to last service end.

const code = ts.transpileModule(readFileSync(new URL("../src/lib/work-span.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function("module", "exports", "require", code)(loaded, loaded.exports, () => {
  throw new Error("work-span must stay import-free");
});
const { workHoursOf } = loaded.exports;

// Riyadh is UTC+3 all year.
const at = (day, hhmm) => new Date(`2026-12-${day}T${hhmm}:00+03:00`).toISOString();
const visit = (key, day, from, to, { tapped = null, completed = true, person = "rose", verdict = "on_time" } = {}) => ({
  visitKey: key,
  personIds: [person],
  arrivalAt: at(day, from),
  endsAt: at(day, to),
  completed,
  serviceTiming: tapped
    ? { startedAt: at(day, tapped[0]), completedAt: at(day, tapped[1]), expectedEndAt: at(day, to), verdict }
    : null,
});

test("out at 10 in the morning, last booking done at 10 at night, is twelve hours", () => {
  const summary = workHoursOf([
    visit("a", "20", "10:00", "11:00"),
    visit("b", "20", "20:30", "22:00"),
  ], "rose");
  assert.equal(summary.days.length, 1);
  assert.equal(summary.days[0].minutes, 12 * 60);
  assert.equal(summary.days[0].visits, 2);
  assert.equal(summary.days[0].fromTaps, false);
});

test("her own taps win over the booking, and a late-forgotten end tap does not", () => {
  const tapped = workHoursOf([visit("a", "20", "10:00", "11:00", { tapped: ["10:20", "11:30"] })], "rose");
  assert.equal(tapped.days[0].minutes, 70);
  assert.equal(tapped.days[0].fromTaps, true);
  const forgotten = workHoursOf([
    visit("a", "20", "10:00", "11:00", { tapped: ["10:20", "18:00"], verdict: "unreliable" }),
  ], "rose");
  // The booked end stands in: 10:20 to 11:00.
  assert.equal(forgotten.days[0].minutes, 40);
});

test("days are kept apart, unfinished visits and other people are left out", () => {
  const summary = workHoursOf([
    visit("a", "20", "10:00", "12:00"),
    visit("b", "21", "15:00", "16:00"),
    visit("c", "21", "18:00", "19:00", { completed: false }),
    visit("d", "21", "08:00", "09:00", { person: "sara" }),
  ], "rose");
  assert.deepEqual(summary.days.map((day) => [day.day, day.minutes]), [["2026-12-20", 120], ["2026-12-21", 60]]);
  assert.equal(summary.totalMinutes, 180);
  assert.equal(summary.averageMinutes, 90);
  assert.equal(summary.longestMinutes, 120);
  assert.deepEqual(workHoursOf([], "rose"), { days: [], totalMinutes: 0, averageMinutes: null, longestMinutes: null });
});

test("a multi-service visit counts once, from its first booked service", () => {
  const summary = workHoursOf([
    { ...visit("a", "20", "10:00", "11:00") },
    { ...visit("a", "20", "11:00", "12:30") },
  ], "rose");
  assert.equal(summary.days[0].visits, 1);
  assert.equal(summary.days[0].minutes, 150);
});
