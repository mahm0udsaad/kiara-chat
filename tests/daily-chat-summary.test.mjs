import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(path, imports = {}) {
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const require = (name) => {
    assert.ok(name in imports, `Unexpected dependency: ${name}`);
    return imports[name];
  };
  new Function("require", "module", "exports", code)(require, loadedModule, loadedModule.exports);
  return loadedModule.exports;
}

const facts = load("src/lib/customer-service-analysis-facts.ts");
const bookingOutcomes = load("src/lib/daily-booking-outcomes.ts");
const dependencies = {
  ai: { generateObject: () => { throw new Error("no model in tests"); }, jsonSchema: (s) => s },
  "@/lib/bot/knowledge": { googleAI: () => null, isBotConfigured: () => false },
  "@/lib/contact-report-outcome": load("src/lib/contact-report-outcome.ts"),
  "@/lib/conversation-meta": load("src/lib/conversation-meta.ts"),
  "@/lib/customer-service-analysis-facts": facts,
  "@/lib/daily-booking-outcomes": bookingOutcomes,
  "@/lib/operations-report": { OPERATIONS_TIME_ZONE: "Asia/Riyadh" },
  "@/lib/phone": load("src/lib/phone.ts"),
  "@/lib/supabase/admin": { getAdminSupabaseClient: () => { throw new Error("no db"); } },
  "@/lib/tenant": { KIARA_RESTAURANT_ID: "r" },
};
const summary = load("src/lib/daily-chat-summary.ts", dependencies);

const msg = (role, at, extra = {}) => ({
  id: at, conversation_id: "c", role, sender_team_member_id: null, content: "x",
  message_type: "text", metadata: null, created_at: at, ...extra,
});

test("a chat waits from the first customer message after the last person's reply", () => {
  assert.equal(
    summary.waitingSinceOf([
      msg("customer", "2026-12-06T07:00:00Z"),
      msg("agent", "2026-12-06T07:05:00Z", { sender_team_member_id: "m1" }),
      msg("customer", "2026-12-06T08:00:00Z"),
      msg("customer", "2026-12-06T08:01:00Z"),
    ]),
    "2026-12-06T08:00:00Z",
  );
});

test("a bot or template answer does not stop the wait", () => {
  assert.equal(
    summary.waitingSinceOf([
      msg("customer", "2026-12-06T07:00:00Z"),
      msg("agent", "2026-12-06T07:00:05Z", { metadata: { source: "bot" } }),
      msg("agent", "2026-12-06T07:00:06Z", { metadata: { source: "welcome" } }),
    ]),
    "2026-12-06T07:00:00Z",
  );
});

test("a reply from the phone (no team member) counts as answered", () => {
  assert.equal(
    summary.waitingSinceOf([msg("customer", "2026-12-06T07:00:00Z"), msg("agent", "2026-12-06T07:10:00Z")]),
    null,
  );
});

test("refs the model made up are dropped, duplicates collapse", () => {
  const known = new Map([["م1", "a"], ["م2", "b"]]);
  assert.deepEqual(summary.resolveRefs(["م2", " م1", "م9", "م2", "#م1"], known), ["b", "a"]);
});

test("a future day or a malformed one is refused", () => {
  assert.throws(() => summary.validateSummaryDay("2999-01-01"), summary.DailySummaryInputError);
  assert.throws(() => summary.validateSummaryDay("06-12-2026"), summary.DailySummaryInputError);
  assert.equal(summary.validateSummaryDay("2026-12-01"), "2026-12-01");
  assert.equal(summary.validateSummaryDay(""), summary.riyadhDay());
});

test("daily summary matches inbound customers to Rekaz and keeps pending and unsupported reasons separate", async () => {
  const day = "2026-12-06";
  const at = (time) => `${day}T${time}:00Z`;
  const phone = (index) => `+96650000000${index}`;
  const threads = [
    ["booked", phone(1), "أريد حجز مساج"],
    ["booked-duplicate", "0500000001", "هل تم الحجز؟"],
    ["price", phone(2), "السعر مرتفع لن أحجز"],
    ["pending", phone(3), "أريد الموعد بعد الظهر"],
    ["unknown", phone(4), "كم سعر المساج؟"],
    ["staff", phone(5), "تم توصيل الأخصائية"],
    ["outbound-only", phone(6), "أرسلت تذكيرًا"],
    ["pending-rekaz", phone(7), "أبغى أحجز"],
    ["cancelled", phone(8), "كنت حاجزة"],
  ];
  const messages = threads.map(([id, , content], index) =>
    msg(id === "outbound-only" ? "agent" : "customer", at(`0${index + 1}:00`), { conversation_id: id, content }),
  );
  const conversations = threads.map(([id, customer_phone]) => ({ id, customer_phone, metadata: id.startsWith("booked")
    ? { booking_stage: "completed" } : id === "pending" ? { booking_stage: "awaiting_confirmation" } : null }));
  const reservations = [
    [phone(1), at("10:00"), "Confirmed"],
    [phone(2), at("02:00"), "Confirmed"],
    [phone(4), "2026-12-07T08:00:00Z", "Confirmed"],
    [phone(7), at("10:00"), "Pending"],
    [phone(8), at("10:00"), "Cancelled"],
  ].map(([customer_phone, booked_at, status]) => ({ customer_phone, booked_at, status }));
  const tables = {
    messages,
    conversations,
    specialists: [{ phone: phone(5) }],
    operation_events: [{ aggregate_id: "pending", occurred_at: at("10:00"), payload: { to: "awaiting_confirmation" } }],
    rekaz_reservations: reservations,
  };
  const query = (table) => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      in: () => builder,
      gte: () => builder,
      lte: () => builder,
      order: () => builder,
      range: () => builder,
      then: (resolve) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(resolve),
    };
    return builder;
  };
  const configured = load("src/lib/daily-chat-summary.ts", {
    ...dependencies,
    "@/lib/bot/knowledge": { googleAI: () => null, isBotConfigured: () => true },
    "@/lib/supabase/admin": { getAdminSupabaseClient: () => ({ from: query }) },
    ai: {
      jsonSchema: (schema) => schema,
      generateObject: ({ prompt }) => {
        const refFor = (content) => prompt.split("### ").find((part) => part.includes(content)).split(" ")[0];
        return { object: {
          headline: "ملخص اليوم",
          topics: [{ title: "الحجوزات", summary: "", refs: [refFor("أريد حجز مساج")] }],
          bookingFindings: [
            { ref: refFor("السعر مرتفع لن أحجز"), kind: "price", evidence: "السعر مرتفع" },
            { ref: refFor("كم سعر المساج؟"), kind: "pending", evidence: "ما أقدر على السعر", waitingFor: "انتظار الدفع", nextAction: "أرسلي رابط الدفع" },
            { ref: refFor("أريد الموعد بعد الظهر"), kind: "pending", evidence: "أريد الموعد بعد الظهر", waitingFor: "العميلة تنتظر موعدًا بعد الظهر", nextAction: "تحققي من موعد متاح بعد الظهر وأرسليه للعميلة" },
          ],
        } };
      },
    },
  });

  const report = await configured.summarizeDailyChats(day);
  const outcomes = report.bookingOutcomes;
  const ids = (chats) => chats.map((chat) => chat.conversationId);
  assert.equal(outcomes.contacted, 7);
  assert.equal(outcomes.booked, 2);
  assert.equal(outcomes.notBooked, 5);
  assert.deepEqual(ids(outcomes.pending), ["pending", "pending-rekaz"]);
  assert.deepEqual(outcomes.pending[0].followUp, {
    waitingFor: "العميلة تنتظر موعدًا بعد الظهر",
    nextAction: "تحققي من موعد متاح بعد الظهر وأرسليه للعميلة",
  });
  assert.match(outcomes.pending[1].followUp.waitingFor, /ركاز/);
  assert.match(outcomes.pending[1].followUp.nextAction, /تحققي/);
  assert.deepEqual(ids(outcomes.unknown), ["unknown"]);
  assert.deepEqual(outcomes.reasons.map(({ label, chats }) => [label, ids(chats)]), [
    ["السعر", ["price"]],
    ["حجز أُلغي أو أُزيل من ركاز", ["cancelled"]],
  ]);
  assert.equal(report.headline, "ملخص اليوم");
  assert.deepEqual(ids(report.topics[0].chats), ["booked"]);
  assert.equal(report.facts.chats, threads.length);
});
