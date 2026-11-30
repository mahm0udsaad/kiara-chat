import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";

/**
 * An employee replies to one message: the quote has to reach the customer's
 * WhatsApp and stay on the bubble in Kiara. The real reply routes, sendReply,
 * lookup and transports run here; only the database and network are replaced.
 */
function load(path, imports = {}, env = {}, fetch = globalThis.fetch) {
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const require = (name) => {
    assert.ok(name in imports, `Unexpected dependency: ${name}`);
    return imports[name];
  };
  new Function("require", "module", "exports", "process", "fetch", code)(
    require, loadedModule, loadedModule.exports, { env }, fetch,
  );
  return loadedModule.exports;
}

const CONVERSATION = "conversation";
const ids = Object.fromEntries(
  ["hers", "image", "document", "meta", "otherNumber", "unknownNumber", "elsewhere", "reaction", "unsent"]
    .map((name) => [name, randomUUID()]),
);
const slot = {
  storage_path: "t/c/offer.jpg", content_type: "image/jpeg", size_bytes: 1, original_filename: "offer.jpg",
};
const row = (id, extra) => ({
  id, conversation_id: CONVERSATION, role: "customer", content: "كم السعر؟", message_type: "text",
  metadata: {}, sender_account: "openwa_cs", external_message_sid: `3EB0${id.slice(0, 8)}`, ...extra,
});
const ROWS = [
  row(ids.hers),
  row(ids.image, { role: "agent", content: "", message_type: "image", metadata: { media: [slot] } }),
  row(ids.document, {
    role: "agent", content: "", message_type: "document",
    metadata: { media: [{ ...slot, content_type: "application/pdf", original_filename: "prices.pdf" }] },
  }),
  // Meta inbound messages have no sender_account; their id shows they are Meta's.
  row(ids.meta, { sender_account: null, external_message_sid: "wamid.HERS" }),
  row(ids.otherNumber, { sender_account: "openwa" }),
  row(ids.unknownNumber, { sender_account: null }),
  row(ids.elsewhere, { conversation_id: "someone-else", content: "private" }),
  row(ids.reaction, { message_type: "reaction" }),
  row(ids.unsent, { role: "agent", external_message_sid: null }),
];

/** `sender`: the number the reply goes out on. `metaReplies`: Meta's answers, in order. */
function kiara({ sender = "openwa_cs", metaReplies = [], lookupFails = false } = {}) {
  const inserted = [];
  const updates = [];
  const requests = [];
  const jobs = [];
  const admin = {
    from: (table) => {
      const filters = {};
      let op = "select";
      const result = () => {
        if (table === "conversations") {
          return { data: { id: CONVERSATION, customer_phone: "+966500000000", customer_name: "سعيد", metadata: {}, reply_sender: null }, error: null };
        }
        if (op === "insert") return { data: { id: "new-message" }, error: null };
        if (op === "update") return { data: null, error: null };
        if (filters.id === "new-message") return { data: { metadata: inserted[0]?.metadata }, error: null };
        if (lookupFails) return { data: null, error: { message: "timeout" } };
        const found = ROWS.find((candidate) =>
          Object.entries(filters).every(([column, value]) => candidate[column] === value));
        return { data: found ?? null, error: null };
      };
      const query = {
        select: () => query,
        eq: (column, value) => { filters[column] = value; return query; },
        insert: (values) => { op = "insert"; inserted.push(values); return query; },
        update: (values) => { op = "update"; if (table === "messages") updates.push(values); return query; },
        single: async () => result(),
        maybeSingle: async () => result(),
        then: (resolve) => resolve(result()),
      };
      return query;
    },
  };
  const supabaseAdmin = { getAdminSupabaseClient: () => admin };
  const tenant = { KIARA_RESTAURANT_ID: "tenant" };
  const fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    if (!url.includes("graph")) return Response.json({ waMessageId: "3EB0NEW" });
    const reply = metaReplies.shift() ?? { messages: [{ id: "wamid.NEW" }] };
    if (reply instanceof Error) throw reply;
    return Response.json(reply, { status: reply.error ? 400 : 200 });
  };
  const env = {
    META_CLOUD_ACCESS_TOKEN: "t", META_CLOUD_PHONE_NUMBER_ID: "PHONE", META_CLOUD_WABA_ID: "W",
  };
  const openwa = load("src/lib/transport/openwa.ts", {}, env, fetch);
  const metaApi = load("src/lib/transport/meta-api.ts", {}, env, fetch);
  const { metaTransport } = load("src/lib/transport/meta.ts", {
    "@/lib/storage-media": {}, "./meta-api": metaApi, "./meta-content": {},
  });
  const transport = sender === "meta"
    ? metaTransport
    : openwa.createOpenWaTransport({ url: "https://engine.example", token: "t" });
  const replyContext = load("src/lib/reply-context.ts", { "@/lib/supabase/admin": supabaseAdmin });
  const field = sender === "openwa";
  const interactions = load("src/lib/interactions.ts", {
    "next/server": { after: (job) => jobs.push(job) },
    crypto: { randomUUID },
    "@/lib/supabase/admin": supabaseAdmin,
    "@/lib/supabase/server": {},
    "@/lib/tenant": tenant,
    "@/lib/transport": { transportErrorCode: () => null, isProviderConfigured: () => false },
    "@/lib/transport/window": { getServiceWindow: async () => ({ open: true }), isWindowClosedError: () => false },
    "@/lib/staff-threads": {
      staffKindForConversation: async () => (field ? "driver" : null),
      inboxTransportFor: async () => transport,
    },
    "@/lib/whatsapp-senders": {
      resolveReplySender: async () => ({ id: sender, provider: sender === "meta" ? "meta" : "openwa" }),
      transportForSender: () => transport,
    },
    "@/lib/templates": {},
    "@/lib/storage-media": {},
    "@/lib/reply-context": replyContext,
  });
  const shared = {
    "@/lib/interactions": interactions,
    "@/lib/reply-context": replyContext,
    "@/lib/inbox": { getConversationById: async () => ({ id: CONVERSATION }) },
    "@/lib/conversation-reply-access": { replyDenialFor: () => null },
    "@/lib/whatsapp-senders-core": { parseSenderId: () => null, SenderError: class extends Error {} },
  };
  const session = { role: "agent", teamMemberId: "member", email: "staff@example.com" };
  const phone = load("src/app/api/mobile/v1/conversations/[id]/reply/route.ts", {
    ...shared,
    "@/lib/mobile/http": {
      authorizeMobileRequest: async () => ({ session }),
      mobileData: (data) => Response.json(data),
      mobileError: (status, code) => Response.json({ code }, { status }),
      mobileServerError: (...args) => { throw args.find((arg) => arg instanceof Error) ?? new Error("server error"); },
    },
  });
  const web = load("src/app/api/conversations/[id]/reply/route.ts", {
    ...shared,
    "next/server": { NextResponse: Response },
    "@/lib/tenant": { ...tenant, getKiaraSession: async () => session },
    "@/lib/conversation-access": { denyIfRouted: async () => null },
  });
  const reply = async (replyToMessageId, route = phone) => {
    const response = await route.POST(
      new Request("https://app.example/reply", {
        method: "POST",
        body: JSON.stringify({ body: "تمام", idempotencyKey: randomUUID(), replyToMessageId }),
      }),
      { params: Promise.resolve({ id: CONVERSATION }) },
    );
    assert.ok(response.ok, `reply route answered ${response.status}`);
    for (const job of jobs.splice(0)) await job();
    return { stored: inserted.at(-1).metadata, requests, updates };
  };
  return { reply, phone, web };
}

for (const route of ["phone", "web"]) {
  test(`${route}: quoting a customer's text reaches WhatsApp and stays on the bubble`, async () => {
    const app = kiara();
    const { stored, requests, updates } = await app.reply(ids.hers, app[route]);
    assert.equal(stored.reply_to.message_id, ids.hers);
    assert.equal(stored.reply_to.role, "customer");
    assert.equal(stored.reply_to.text, "كم السعر؟");
    assert.equal(stored.replied_to_message_id, ids.hers);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.body, "تمام");
    assert.deepEqual(requests[0].body.quoted, {
      waMessageId: ROWS[0].external_message_sid, fromMe: false,
      messageType: "text", body: "كم السعر؟", filename: null,
    });
    assert.equal(updates[0].delivery_status, "sent");
    assert.equal(updates[0].external_message_sid, "3EB0NEW");
    // Settling the delivery status keeps the quote.
    assert.equal(updates[0].metadata.reply_to.message_id, ids.hers);
  });
}

test("quoting an image keeps its picture; quoting a document sends its name", async () => {
  const image = await kiara().reply(ids.image);
  assert.deepEqual(image.stored.reply_to.media, [slot]);
  assert.equal(image.requests[0].body.quoted.messageType, "image");
  assert.equal(image.requests[0].body.quoted.fromMe, true);
  const document = await kiara().reply(ids.document);
  assert.equal(document.requests[0].body.quoted.filename, "prices.pdf");
});

test("an original on another or unknown number is shown in Kiara but not sent as a quote", async () => {
  const cases = [
    ["openwa_cs", ids.otherNumber],
    ["openwa_cs", ids.unknownNumber],
    ["openwa_cs", ids.meta],
    ["openwa_cs", ids.reaction],
    ["openwa_cs", ids.unsent],
    ["openwa", ids.hers],
    ["meta", ids.hers],
    ["meta", ids.unknownNumber],
  ];
  for (const [sender, original] of cases) {
    const { stored, requests } = await kiara({ sender }).reply(original);
    assert.equal(stored.reply_to.message_id, original);
    assert.equal(requests.length, 1);
    assert.equal("quoted" in requests[0].body, false);
    assert.equal("context" in requests[0].body, false);
  }
});

test("an invalid, missing or foreign original never stops the reply", async () => {
  for (const original of ["not-a-uuid", "", 5, {}, randomUUID(), ids.elsewhere]) {
    const { stored, requests } = await kiara().reply(original);
    assert.equal("reply_to" in stored, false);
    assert.equal(requests[0].body.body, "تمام");
    assert.equal("quoted" in requests[0].body, false);
  }
  const warn = console.warn;
  console.warn = () => {};
  try {
    const { stored, requests } = await kiara({ lookupFails: true }).reply(ids.hers);
    assert.equal("reply_to" in stored, false);
    assert.equal(requests.length, 1);
  } finally {
    console.warn = warn;
  }
});

test("a normal reply is sent and stored without a quote", async () => {
  for (const sender of ["openwa_cs", "openwa", "meta"]) {
    const { stored, requests } = await kiara({ sender }).reply(undefined);
    assert.equal("reply_to" in stored, false);
    assert.equal("replied_to_message_id" in stored, false);
    assert.equal(requests.length, 1);
    if (sender === "meta") assert.equal("context" in requests[0].body, false);
    else assert.deepEqual(requests[0].body, { to: "+966500000000", body: "تمام" });
  }
});

test("Meta gets its own message id, and a refused quote is sent again without it", async () => {
  const { requests } = await kiara({ sender: "meta" }).reply(ids.meta);
  assert.deepEqual(requests[0].body.context, { message_id: "wamid.HERS" });

  const warn = console.warn;
  const error = console.error;
  console.warn = console.error = () => {};
  try {
    for (const code of [100, 131009]) {
      const refused = await kiara({
        sender: "meta", metaReplies: [{ error: { code, message: "Invalid parameter" } }],
      }).reply(ids.meta);
      assert.equal(refused.requests.length, 2);
      assert.equal("context" in refused.requests[1].body, false);
      assert.equal(refused.requests[1].body.text.body, "تمام");
      assert.equal(refused.updates[0].delivery_status, "sent");
    }
    // Anything that might already have been sent is never sent twice.
    for (const failure of [{ error: { code: 131000 } }, { error: { code: 1 } }, new Error("socket closed")]) {
      const failed = await kiara({ sender: "meta", metaReplies: [failure] }).reply(ids.meta);
      assert.equal(failed.requests.length, 1);
      assert.equal(failed.updates[0].delivery_status, "failed");
    }
  } finally {
    console.warn = warn;
    console.error = error;
  }
});

test("a driver is quoted by name, not as the customer", async () => {
  const { stored, requests } = await kiara({ sender: "openwa" }).reply(ids.otherNumber);
  assert.equal(stored.reply_to.sender_name, "سعيد");
  assert.equal(requests[0].body.quoted.waMessageId, ROWS[4].external_message_sid);
  const customer = await kiara().reply(ids.hers);
  assert.equal("sender_name" in customer.stored.reply_to, false);
});
