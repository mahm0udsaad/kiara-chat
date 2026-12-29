import assert from "node:assert/strict";
import test from "node:test";
import { canOpenPass, isInAppBrowser } from "../src/lib/wallet-browser.ts";

const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const webView = `${ios} Mobile/15E148`;
const safari = `${ios} Version/26.1 Mobile/15E148 Safari/604.1`;
const chrome = `${ios} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1`;

test("an app's web view never gets the pass file", () => {
  assert.equal(isInAppBrowser(webView), true);
  assert.equal(canOpenPass({ userAgent: webView }), false);
  assert.equal(isInAppBrowser(`${safari} WhatsApp/2.26`), true);
  assert.equal(isInAppBrowser(`${webView} Instagram 300.0`), true);
});

test("a web view posing as Safari is caught inside the page", () => {
  assert.equal(canOpenPass({ userAgent: safari }), false);
});

test("Safari and Chrome on iPhone open the pass", () => {
  assert.equal(canOpenPass({ userAgent: safari, serviceWorker: {} }), true);
  assert.equal(canOpenPass({ userAgent: chrome }), true);
  assert.equal(isInAppBrowser(safari), false);
  assert.equal(isInAppBrowser(chrome), false);
});

test("a Mac keeps its button", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1 Safari/605.1.15";
  assert.equal(canOpenPass({ userAgent: mac }), true);
  assert.equal(isInAppBrowser(mac), false);
});
