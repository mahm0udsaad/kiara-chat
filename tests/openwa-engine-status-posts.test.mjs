import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import ts from "typescript";

/** Lifted out of the real server.js, which connects to WhatsApp when imported. */
const source = readFileSync(process.env.ENGINE_FILE || new URL("../ops/kiara-wa-service/src/server.js", import.meta.url), "utf8");
const picked = ts.createSourceFile("server.js", source, ts.ScriptTarget.Latest, true).statements
  .find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "keepIncomingMoving");
assert.ok(picked);

function connect(t, { ackFails = false } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const acked = [], sent = [], warnings = [];
  const ws = Object.assign(new EventEmitter(), { isOpen: true });
  new Function("logger", "NEXT_BATCH_DELAY_MS", `${picked.getText()}\nreturn keepIncomingMoving;`)(
    { warn: (_o, msg) => warnings.push(msg) }, 1000,
  )({
    ws,
    sendMessageAck: async (node) => { if (ackFails) throw new Error("closed"); acked.push(node.attrs.id); },
    sendNode: async (node) => { sent.push(node); },
  });
  const waiting = (id, tag = "message") => ws.emit("frame", { tag, attrs: { id, offline: "1" } });
  return { ws, acked, sent, warnings, waiting };
}

test("a status post is confirmed", (t) => {
  const c = connect(t);
  c.ws.emit("CB:status", { tag: "status", attrs: { id: "S1", from: "status@broadcast" } });
  assert.deepEqual(c.acked, ["S1"]);
});

test("a confirmation that cannot be sent is logged, not thrown", async (t) => {
  const c = connect(t, { ackFails: true });
  c.ws.emit("CB:status", { tag: "status", attrs: { id: "S1" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(c.warnings, ["status post not confirmed"]);
});

test("the next batch is asked for once each batch stops arriving, until the end marker", (t) => {
  const c = connect(t);
  c.ws.emit("CB:ib,,offline_preview", {});
  c.waiting("A"); c.waiting("B", "receipt");
  assert.equal(c.sent.length, 0);
  t.mock.timers.tick(1000);
  assert.deepEqual(c.sent, [{ tag: "ib", attrs: {}, content: [{ tag: "offline_batch", attrs: { count: "100" } }] }]);
  t.mock.timers.tick(10_000);
  assert.equal(c.sent.length, 1, "nothing arrived, so nothing more is asked");
  c.waiting("C");
  t.mock.timers.tick(1000);
  assert.equal(c.sent.length, 2);
  c.waiting("D");
  c.ws.emit("CB:ib,,offline", {});
  t.mock.timers.tick(1000);
  assert.equal(c.sent.length, 2);
});

test("live messages and closed connections ask for nothing", (t) => {
  const c = connect(t);
  c.waiting("before the preview");
  c.ws.emit("CB:ib,,offline_preview", {});
  c.ws.emit("frame", { tag: "message", attrs: { id: "live" } });
  c.waiting("A");
  c.ws.emit("close");
  t.mock.timers.tick(5000);
  assert.equal(c.sent.length, 0);
});
