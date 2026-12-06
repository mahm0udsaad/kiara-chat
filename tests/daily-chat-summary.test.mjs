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
const summary = load("src/lib/daily-chat-summary.ts", {
  ai: { generateObject: () => { throw new Error("no model in tests"); }, jsonSchema: (s) => s },
  "@/lib/bot/knowledge": { googleAI: () => null, isBotConfigured: () => false },
  "@/lib/conversation-meta": { isGroupConversation: () => false },
  "@/lib/customer-service-analysis-facts": facts,
  "@/lib/operations-report": { OPERATIONS_TIME_ZONE: "Asia/Riyadh" },
  "@/lib/supabase/admin": { getAdminSupabaseClient: () => { throw new Error("no db"); } },
  "@/lib/tenant": { KIARA_RESTAURANT_ID: "r" },
});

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
