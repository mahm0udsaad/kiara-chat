import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";

/**
 * Customers' PDFs "never arrived" (2026-12-15). The engine posted every file
 * inline as base64, and Vercel refuses a request over 4.5 MB with 413 before
 * Kiara sees it, so any file over ~3.3 MB took its whole message with it.
 * The functions are lifted out of server.js by name (importing it opens a
 * WhatsApp socket).
 */
const source = readFileSync(new URL("../ops/kiara-wa-service/src/server.js", import.meta.url), "utf8");
const WANTED = new Set(["INLINE_MEDIA_MAX_BYTES", "MEDIA_HOLD_MS", "heldMedia", "holdMedia", "mediaForIngest"]);
const file = ts.createSourceFile("server.js", source, ts.ScriptTarget.Latest, true);
const picked = file.statements.filter((statement) =>
  ts.isFunctionDeclaration(statement)
    ? WANTED.has(statement.name?.text)
    : ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some((d) => WANTED.has(d.name.getText())));
assert.equal(picked.length, WANTED.size, "server.js no longer has every function this test needs");
const engine = new Function(
  "crypto", "process",
  `${picked.map((statement) => statement.getText()).join("\n")}
  return { INLINE_MEDIA_MAX_BYTES, MEDIA_HOLD_MS, heldMedia, holdMedia, mediaForIngest };`,
)(crypto, { env: {} });

/** Vercel's own limit on a function's request body. */
const VERCEL_BODY_LIMIT = 4.5 * 1024 * 1024;

test("a file that fits goes inline, as before", () => {
  const photo = Buffer.alloc(200_000, 1);
  const item = engine.mediaForIngest(photo, "image/jpeg", null);
  assert.equal(Buffer.from(item.base64, "base64").length, photo.length);
  assert.equal(item.mediaId, undefined);
  assert.equal(engine.heldMedia.size, 0);
});

test("the largest inline file still fits in one Vercel request", () => {
  const largest = Buffer.alloc(engine.INLINE_MEDIA_MAX_BYTES, 7);
  const body = JSON.stringify({ type: "message", media: [engine.mediaForIngest(largest, "application/pdf", "x.pdf")] });
  assert.ok(Buffer.byteLength(body) < VERCEL_BODY_LIMIT, `${Buffer.byteLength(body)} bytes`);
});

test("a bigger file is held and sent by id, which Kiara's check accepts", () => {
  const pdf = Buffer.alloc(engine.INLINE_MEDIA_MAX_BYTES + 1, 2);
  const item = engine.mediaForIngest(pdf, "application/pdf", "إيصال.pdf");
  assert.equal(item.base64, undefined);
  assert.equal(item.size, pdf.length);
  assert.equal(item.filename, "إيصال.pdf");
  assert.match(item.mediaId, /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(engine.heldMedia.get(item.mediaId).buffer, pdf);
  assert.ok(Buffer.byteLength(JSON.stringify({ media: [item] })) < 1000);
  engine.heldMedia.clear();
});

test("files nobody fetched are let go after the hold time", () => {
  const start = 1_000_000;
  const old = engine.holdMedia(Buffer.alloc(10), "application/pdf", start);
  const fresh = engine.holdMedia(Buffer.alloc(10), "application/pdf", start + engine.MEDIA_HOLD_MS);
  engine.holdMedia(Buffer.alloc(10), "application/pdf", start + engine.MEDIA_HOLD_MS + 1);
  assert.equal(engine.heldMedia.has(old), false);
  assert.equal(engine.heldMedia.has(fresh), true);
  engine.heldMedia.clear();
});
