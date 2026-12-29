import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LOYALTY_MESSAGE_MAX,
  bookingTotals,
  bookingTrack,
  inviteText,
  isAddOn,
  programLines,
  visitNotice,
} from "../src/lib/loyalty-text.ts";

const program = {
  cardTitle: "بطاقة ولاء كيارا",
  terms: "",
  welcome: { percent: 15, days: 40 },
  tracks: [
    { key: "services", required: 3, rewardText: "بدكير يد أو بدكير قدم", rewardDays: 30 },
    { key: "massage", required: 5, rewardText: "جلسة مساج", rewardDays: 0 },
  ],
};
const card = (services, massage) => ({
  tracks: [
    { key: "services", title: "الخدمات", stamps: services, required: 3, rewardText: program.tracks[0].rewardText },
    { key: "massage", title: "المساج", stamps: massage, required: 5, rewardText: "جلسة مساج" },
  ],
});

test("the mobile copy of the wording is the same file", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.equal(read("../apps/mobile/lib/loyalty-text.ts"), read("../src/lib/loyalty-text.ts"));
});

test("Rekaz names land in the right row, stretched letters included", () => {
  for (const name of ["مسـاج البقشه التايلنديه 🍃", "- مساج vip - 🍃", "المسـاج اللمفاوي للوجه 🍃"]) {
    assert.equal(bookingTrack(name), "massage", name);
  }
  assert.equal(bookingTrack("بديكير و مناكير كلاسيكي🍃"), "services");
  assert.ok(isAddOn("إضافة لون عادي  🍃") && isAddOn("مشروب استرخاء"));
  assert.ok(!isAddOn("لون فرنسي يد  🍃"));
});

test("ticked bookings add their quantity to their row", () => {
  const bookings = [
    { id: "a", quantity: 2, track: "services" },
    { id: "b", quantity: 1, track: "massage" },
    { id: "c", quantity: 1, track: "services" },
  ];
  assert.deepEqual(bookingTotals(bookings, new Set(["a", "b"])), { services: 2, massage: 1 });
});

test("the visit notice names only the rows it changed and fits the lock screen", () => {
  assert.match(visitNotice(card(0, 0), { services: 2, massage: 0 }), /الخدمات: ٢ من ٣$/);
  assert.doesNotMatch(visitNotice(card(0, 0), { services: 2, massage: 0 }), /المساج/);
  const both = visitNotice(card(2, 4), { services: 1, massage: 1 });
  assert.match(both, /اكتملت أختام الخدمات.*اكتملت أختام المساج/);
  assert.ok(both.length <= LOYALTY_MESSAGE_MAX, `${both.length}`);
});

test("the invite carries her own welcome date and drops it once it has passed", () => {
  const live = inviteText("نورة", program, { welcome: { percent: 15, until: "2027-02-07T12:00:00Z" } });
  assert.match(live, /خصم ١٥٪ حتى ٧ فبراير/);
  assert.doesNotMatch(inviteText("نورة", program, { welcome: null }), /خصم/);
  assert.equal(programLines(program).length, 3);
});
