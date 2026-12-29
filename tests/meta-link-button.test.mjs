import { afterEach, expect, mock, test } from "bun:test";

mock.module("server-only", () => ({}));
mock.module("@/lib/storage-media", () => ({
  WHATSAPP_MEDIA_BUCKET: "whatsapp-media",
  signMediaUrl: async () => "https://files.test/invite.png",
}));
Object.assign(process.env, {
  META_CLOUD_ACCESS_TOKEN: "test",
  META_CLOUD_PHONE_NUMBER_ID: "1",
});
const { metaTransport } = await import("../src/lib/transport/meta.ts");

const url = "https://kiara.test/card/abc";
const link = { label: "إضافة البطاقة", url };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers each Graph call in turn and records what was sent. */
function graph(...answers) {
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    const { status = 200, body = { messages: [{ id: "wamid.1" }] } } = answers[sent.length - 1] ?? {};
    return Response.json(body, { status });
  };
  return sent;
}
const invite = {
  base64: "",
  contentType: "image/png",
  storagePath: "p",
  caption: `أهلاً\n${url}`,
  link,
};

test("an invite goes out as picture, text and one button", async () => {
  const sent = graph();
  await metaTransport.sendMedia("+966500000001", invite);
  expect(sent).toHaveLength(1);
  expect(sent[0].type).toBe("interactive");
  expect(sent[0].to).toBe("966500000001");
  expect(sent[0].interactive).toEqual({
    type: "cta_url",
    header: { type: "image", image: { link: "https://files.test/invite.png" } },
    body: { text: "أهلاً" },
    action: { name: "cta_url", parameters: { display_text: link.label, url } },
  });
  expect(link.label.length).toBeLessThanOrEqual(20);
});

test("a stamp update is text over a button", async () => {
  const sent = graph();
  await metaTransport.sendText("+966500000001", `ختم جديد\n${url}`, { link });
  expect(sent[0].interactive.header).toBeUndefined();
  expect(sent[0].interactive.body.text).toBe("ختم جديد");
});

test("a refused button falls back to the picture with the link in its caption", async () => {
  const sent = graph({ status: 400, body: { error: { code: 100, message: "invalid" } } });
  await metaTransport.sendMedia("+966500000001", invite);
  expect(sent[1].type).toBe("image");
  expect(sent[1].image.caption).toContain(url);
});

test("a server error is not retried, so she never gets it twice", async () => {
  const sent = graph({ status: 500, body: { error: { code: 131000, message: "down" } } });
  await expect(metaTransport.sendMedia("+966500000001", invite)).rejects.toThrow();
  expect(sent).toHaveLength(1);
});
