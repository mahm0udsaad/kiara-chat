import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

/**
 * The engine opens a WhatsApp socket as soon as it is imported, so its quote
 * code is lifted out of the real server.js by name and run on its own.
 */
const source = readFileSync(
  new URL("../ops/kiara-wa-service/src/server.js", import.meta.url),
  "utf8",
);
const WANTED = new Set([
  "unwrapMessage", "bodyFromMessage", "describeSpecial", "mediaNode",
  "QUOTE_WRAPPERS", "unwrapForQuote", "quotedFromMe",
  "MAX_QUOTE_TEXT", "MAX_QUOTE_THUMBNAIL_BYTES", "quotedOf",
  "QUOTED_CONTENT", "quotedForSend",
]);
const file = ts.createSourceFile("server.js", source, ts.ScriptTarget.Latest, true);
const picked = file.statements.filter((statement) =>
  ts.isFunctionDeclaration(statement)
    ? WANTED.has(statement.name?.text)
    : ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some((d) => WANTED.has(d.name.getText())));
assert.equal(picked.length, WANTED.size, "server.js no longer has every function this test needs");

// Same behaviour as the two Baileys helpers (7.0.0-rc14) these functions use.
const getContentType = (content) =>
  content && Object.keys(content).find((key) =>
    (key === "conversation" || key.includes("Message")) && key !== "senderKeyDistributionMessage");
const jidNormalizedUser = (jid) => {
  const [user, server] = String(jid).split("@");
  return server ? `${user.split(":")[0]}@${server === "c.us" ? "s.whatsapp.net" : server}` : "";
};
const { quotedOf, quotedForSend } = new Function(
  "getContentType", "jidNormalizedUser", "logger",
  `${picked.map((statement) => statement.getText()).join("\n")}\nreturn { quotedOf, quotedForSend };`,
)(getContentType, jidNormalizedUser, { warn() {} });

const OWN = ["966500000001:12@s.whatsapp.net", "111:12@lid"];
const contextInfo = (quotedMessage, extra = {}) =>
  ({ stanzaId: "WA-ORIGINAL", participant: "966500000001@s.whatsapp.net", quotedMessage, ...extra });

test("a text reply to a staff image names it and carries its preview", () => {
  const jpegThumbnail = new Uint8Array([0xff, 0xd8, 0xff]);
  assert.deepEqual(
    quotedOf({
      extendedTextMessage: {
        text: "هذي",
        contextInfo: contextInfo({ imageMessage: { caption: "العرض", jpegThumbnail } }),
      },
    }, OWN),
    {
      waMessageId: "WA-ORIGINAL",
      fromMe: true,
      messageType: "image",
      body: "العرض",
      thumbnail: Buffer.from(jpegThumbnail).toString("base64"),
    },
  );
});

test("every kind of message that can be a reply is read, wrapped or not", () => {
  const node = { contextInfo: contextInfo({ conversation: "كم السعر؟" }) };
  const kinds = [
    "extendedTextMessage", "imageMessage", "videoMessage", "audioMessage", "documentMessage",
    "stickerMessage", "locationMessage", "contactMessage", "buttonsResponseMessage",
  ];
  for (const kind of kinds) {
    const message = { messageContextInfo: { deviceListMetadataVersion: 2 }, [kind]: node };
    const wrapped = [
      message,
      { ephemeralMessage: { message } },
      { viewOnceMessageV2Extension: { message } },
      { ephemeralMessage: { message: { documentWithCaptionMessage: { message } } } },
    ];
    for (const shape of wrapped) {
      const quoted = quotedOf(shape, OWN);
      assert.equal(quoted?.waMessageId, "WA-ORIGINAL", kind);
      assert.equal(quoted.body, "كم السعر؟");
      assert.equal(quoted.messageType, "text");
    }
  }
});

test("the quoted message is described by what it was", () => {
  const describe = (quotedMessage) => {
    const { messageType, body } = quotedOf(
      { extendedTextMessage: { text: "؟", contextInfo: contextInfo(quotedMessage) } }, OWN);
    return [messageType, body];
  };
  assert.deepEqual(describe({ audioMessage: { ptt: true } }), ["voice", ""]);
  assert.deepEqual(describe({ audioMessage: { ptt: false } }), ["audio", ""]);
  assert.deepEqual(describe({ videoMessage: { caption: "شاهدي" } }), ["video", "شاهدي"]);
  assert.deepEqual(describe({ documentMessage: { fileName: "offer.pdf" } }), ["document", "offer.pdf"]);
  assert.deepEqual(
    describe({ ephemeralMessage: { message: { extendedTextMessage: { text: "أهلًا" } } } }),
    ["text", "أهلًا"],
  );
  assert.equal(describe({ locationMessage: { degreesLatitude: 17, degreesLongitude: 44 } })[0], "location");
  // No copy at all: the id alone still travels.
  for (const empty of [undefined, null, {}]) assert.deepEqual(describe(empty), [null, ""]);
});

test("the author is known from a phone or a lid, and never guessed", () => {
  const authorOf = (participant, own = OWN) =>
    quotedOf({ extendedTextMessage: { contextInfo: contextInfo(null, { participant }) } }, own).fromMe;
  assert.equal(authorOf("966500000001:3@s.whatsapp.net"), true);
  assert.equal(authorOf("111@lid"), true);
  assert.equal(authorOf("966500000002@s.whatsapp.net"), false);
  assert.equal(authorOf("222@lid"), false);
  // A lid cannot be compared with a phone-only identity.
  assert.equal(authorOf("111@lid", [OWN[0], undefined]), null);
  assert.equal(authorOf(undefined), null);
});

test("normal messages, forwards, mentions, timers and reactions are not replies", () => {
  for (const message of [
    undefined,
    null,
    { conversation: "مرحبا" },
    { extendedTextMessage: { text: "مرحبا" } },
    { extendedTextMessage: { text: "مرحبا", contextInfo: { isForwarded: true, forwardingScore: 1 } } },
    { imageMessage: { contextInfo: { expiration: 86400, mentionedJid: ["111@lid"] } } },
    { reactionMessage: { key: { id: "WA-ORIGINAL" }, text: "👍" } },
  ]) {
    assert.equal(quotedOf(message, OWN), null);
  }
});

test("an oversized preview is left out, and long text is cut", () => {
  const quoted = quotedOf({
    extendedTextMessage: {
      contextInfo: contextInfo({
        imageMessage: { caption: "x".repeat(5000), jpegThumbnail: new Uint8Array(70 * 1024) },
      }),
    },
  }, OWN);
  assert.equal(quoted.thumbnail, null);
  assert.equal(quoted.body.length, 1000);
});

/* ---- Outgoing: a staff reply that quotes a message ---- */

const JID = "966500000002@s.whatsapp.net";
const outgoing = (extra) =>
  quotedForSend({ waMessageId: "WA-ORIGINAL", fromMe: false, messageType: "text", body: "كم السعر؟", filename: null, ...extra }, JID);

test("a staff reply quotes the original by id, in the same chat, with its content", () => {
  assert.deepEqual(outgoing(), {
    key: { remoteJid: JID, fromMe: false, id: "WA-ORIGINAL" },
    message: { conversation: "كم السعر؟" },
  });
  const image = outgoing({ fromMe: true, messageType: "image", body: "" });
  assert.equal(image.key.fromMe, true);
  assert.deepEqual(Object.keys(image.message), ["imageMessage"]);
  assert.equal(outgoing({ messageType: "voice", body: "" }).message.audioMessage.ptt, true);
  assert.equal(outgoing({ messageType: "document", filename: "a.pdf" }).message.documentMessage.fileName, "a.pdf");
  assert.equal(outgoing({ body: "x".repeat(5000) }).message.conversation.length, 1000);
});

test("a quote that can't be used is dropped, so the reply still goes", () => {
  for (const quoted of [undefined, null, "x", 5, [], {}, { waMessageId: "WA" }, { waMessageId: " ", fromMe: true }]) {
    assert.equal(quotedForSend(quoted, JID), null);
  }
  // No content to draw a quote from; Baileys would throw on it.
  for (const messageType of ["text", "unsupported", "toString", null]) {
    assert.equal(outgoing({ messageType, body: "" }), null);
  }
  assert.equal(outgoing({ fromMe: "no" }), null);
});
