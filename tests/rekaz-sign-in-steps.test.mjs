import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const code = ts.transpileModule(
  readFileSync(new URL("../src/lib/rekaz-sign-in-steps.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const loaded = { exports: {} };
new Function("module", "exports", code)(loaded, loaded.exports);
const {
  mergeSetCookies,
  cookieHeader,
  antiForgeryToken,
  readLoginAnswer,
  readCodeOptions,
  readVerifyAnswer,
  readRefusal,
  describeRefusal,
  needsPhoneSetup,
} = loaded.exports;

const now = Date.parse("2026-12-07T12:00:00Z");

test("set-cookie lines land in the jar without their attributes", () => {
  // The exact shapes Rekaz sent to application-configuration on 2026-12-07.
  const { jar, changed } = mergeSetCookies(
    {},
    [
      "__tenant=3a1f3638-e6dc-d864-4aa7-df60cdbb1146; expires=Sun, 07 Dec 2036 12:59:14 GMT; path=/",
      ".AspNetCore.Antiforgery.x4_-GVcQGPs=CfDJ8M6Z==abc; path=/; samesite=strict; httponly",
      "XSRF-TOKEN=CfDJ8M6Z%2Bxyz; expires=Thu, 04 Dec 2036 12:59:14 GMT; path=/; secure; samesite=none",
      'SIGNALR_STICKY="Cg4xMC4zMC4"; Path=/; Secure; HttpOnly',
    ],
    now,
  );
  assert.equal(changed, true);
  assert.deepEqual(jar, {
    __tenant: "3a1f3638-e6dc-d864-4aa7-df60cdbb1146",
    ".AspNetCore.Antiforgery.x4_-GVcQGPs": "CfDJ8M6Z==abc",
    "XSRF-TOKEN": "CfDJ8M6Z%2Bxyz",
    SIGNALR_STICKY: '"Cg4xMC4zMC4"',
  });
  assert.equal(antiForgeryToken(jar), "CfDJ8M6Z+xyz");
  assert.match(cookieHeader(jar), /^__tenant=3a1f.*; XSRF-TOKEN=CfDJ8M6Z%2Bxyz; SIGNALR_STICKY="Cg4xMC4zMC4"$/);
});

test("a cookie the server expires or empties leaves the jar", () => {
  const start = { ".AspNetCore.Identity.Application": "old", "Identity.TwoFactorUserId": "pending" };
  const { jar, changed } = mergeSetCookies(
    start,
    [
      "Identity.TwoFactorUserId=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/",
      ".AspNetCore.Identity.Application=new; expires=Mon, 21 Dec 2026 12:00:00 GMT; path=/",
    ],
    now,
  );
  assert.equal(changed, true);
  assert.deepEqual(jar, { ".AspNetCore.Identity.Application": "new" });
  assert.deepEqual(start, {
    ".AspNetCore.Identity.Application": "old",
    "Identity.TwoFactorUserId": "pending",
  });
});

test("the same cookie again is not a change", () => {
  const { changed } = mergeSetCookies({ a: "1" }, ["a=1; path=/"], now);
  assert.equal(changed, false);
});

test("login answers: signed in, code needed, refused", () => {
  assert.deepEqual(readLoginAnswer({ success: true, redirectUrl: null }), { kind: "signed_in" });
  assert.deepEqual(
    readLoginAnswer({ success: false, redirectUrl: "/Account/TwoFactor?rememberMe=True" }),
    { kind: "needs_code" },
  );
  // Rekaz's real answer to a wrong email/password on 2026-12-07.
  assert.deepEqual(
    readLoginAnswer({
      success: false,
      errorMessage: "البريد الإلكتروني أو كلمة المرور غير صحيحة",
      redirectUrl: null,
      tenantId: null,
    }),
    { kind: "rejected", message: "البريد الإلكتروني أو كلمة المرور غير صحيحة" },
  );
  assert.deepEqual(readLoginAnswer(null), { kind: "rejected", message: null });
});

test("code options keep only SMS and email, in that order", () => {
  assert.deepEqual(
    readCodeOptions({
      methods: [0, 4, 2, 1],
      maskedPhoneNumber: "+9665•••••362",
      maskedEmail: "m•••@gmail.com",
      expiresAt: "2026-12-07T12:10:00Z",
    }),
    {
      methods: ["phone", "email"],
      maskedPhone: "+9665•••••362",
      maskedEmail: "m•••@gmail.com",
      expiresAt: "2026-12-07T12:10:00Z",
    },
  );
  assert.deepEqual(readCodeOptions({ methods: [0] }).methods, []);
});

test("verify answers: accepted, locked, wrong code", () => {
  assert.deepEqual(readVerifyAnswer({ succeeded: true, method: 2 }), { kind: "verified" });
  assert.deepEqual(readVerifyAnswer({ succeeded: false, isLockedOut: true }), { kind: "locked" });
  assert.deepEqual(readVerifyAnswer({ succeeded: false, errorMessage: "الرمز غير صحيح" }), {
    kind: "wrong_code",
    message: "الرمز غير صحيح",
  });
});

test("a phone-setup refusal is recognised, and still is after being stored", () => {
  const refusal = readRefusal(403, {
    error: { code: "SP:TwoFactor:SetupRequired", message: "فعّل التحقق بخطوتين للمتابعة." },
  });
  assert.deepEqual(refusal, {
    status: 403,
    code: "SP:TwoFactor:SetupRequired",
    message: "فعّل التحقق بخطوتين للمتابعة.",
  });
  const stored = describeRefusal("رفض ركاز الجلسة", refusal);
  assert.equal(
    stored,
    "رفض ركاز الجلسة (HTTP 403 · SP:TwoFactor:SetupRequired · فعّل التحقق بخطوتين للمتابعة.)",
  );
  assert.equal(needsPhoneSetup(stored), true);
  assert.equal(needsPhoneSetup(readRefusal(403, { code: "two_factor_setup_required" }).code), true);
});

test("any other refusal is not taken for phone setup", () => {
  const denied = readRefusal(403, { error: { code: "Volo.Authorization:010001", message: "ممنوع" } });
  assert.equal(needsPhoneSetup(denied.code), false);
  for (const body of [null, "", "<html>", [], { error: "x" }, { error: null }]) {
    assert.deepEqual(readRefusal(401, body), { status: 401, code: null, message: null });
  }
  assert.equal(describeRefusal("رفض ركاز الجلسة", readRefusal(401, null)), "رفض ركاز الجلسة (HTTP 401)");
  assert.equal(needsPhoneSetup(null), false);
});
