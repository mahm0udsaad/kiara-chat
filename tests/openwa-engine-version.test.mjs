import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

/** Lifted out of the real server.js, which connects to WhatsApp when imported. */
const source = readFileSync(new URL("../ops/kiara-wa-service/src/server.js", import.meta.url), "utf8");
const WANTED = new Set([
  "KNOWN_GOOD_VERSION", "VERSION_LIST_URL", "refusedVersions",
  "parseVersion", "versionCandidates", "pickVersion", "publishedVersion", "chooseVersion",
]);
const picked = ts.createSourceFile("server.js", source, ts.ScriptTarget.Latest, true).statements
  .filter((statement) => ts.isFunctionDeclaration(statement)
    ? WANTED.has(statement.name?.text)
    : ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some((d) => WANTED.has(d.name.getText())));
assert.equal(picked.length, WANTED.size);

const RETIRED = [2, 3000, 1043857760];
function engine({ list, env = {} }) {
  return new Function("fetch", "fetchLatestBaileysVersion", "logger", "process",
    `${picked.map((s) => s.getText()).join("\n")}
     return { chooseVersion, refusedVersions, parseVersion, KNOWN_GOOD_VERSION };`,
  )(list, async () => ({ version: RETIRED }), { warn() {} }, { env });
}
const listing = (currentVersion) => async () => Response.json({ currentVersion });

test("the published version beats the older one Baileys recommends", async () => {
  const { chooseVersion } = engine({ list: listing("2.3000.1099999999-alpha") });
  assert.deepEqual(await chooseVersion(), [2, 3000, 1099999999]);
});

test("with the list down or unreadable, the last version known to work is used", async () => {
  for (const list of [
    async () => { throw new Error("offline"); },
    async () => new Response("no", { status: 500 }),
    async () => new Response("not json"),
    async () => Response.json(null),
    listing("latest"),
    listing(undefined),
  ]) {
    const { chooseVersion, KNOWN_GOOD_VERSION } = engine({ list });
    assert.deepEqual(await chooseVersion(), KNOWN_GOOD_VERSION);
  }
});

test("a refused version is skipped, and a newly published one is picked up", async () => {
  let current = "2.3000.1099999999-alpha";
  const { chooseVersion, refusedVersions, KNOWN_GOOD_VERSION } = engine({
    list: async () => Response.json({ currentVersion: current }),
  });
  const refuse = async () => {
    const version = await chooseVersion();
    refusedVersions.add(version.join("."));
    return version;
  };
  assert.deepEqual(await refuse(), [2, 3000, 1099999999]);
  assert.deepEqual(await refuse(), KNOWN_GOOD_VERSION);
  assert.deepEqual(await refuse(), RETIRED);
  // All refused: start over instead of giving up.
  assert.deepEqual(await refuse(), [2, 3000, 1099999999]);
  current = "2.3000.1100000000-alpha";
  assert.deepEqual(await chooseVersion(), [2, 3000, 1100000000]);
});

test("WA_VERSION is tried first, and ignored when it is not a version", async () => {
  const list = listing("2.3000.1099999999");
  assert.deepEqual(await engine({ list, env: { WA_VERSION: "2.3000.5" } }).chooseVersion(), [2, 3000, 5]);
  assert.deepEqual(await engine({ list, env: { WA_VERSION: "newest" } }).chooseVersion(), [2, 3000, 1099999999]);
});

test("the socket uses the chosen version, and a 405 marks it refused", () => {
  assert.match(source, /const version = await chooseVersion\(\);/);
  assert.match(source, /if \(code === 405\) refusedVersions\.add\(version\.join\("\."\)\);/);
});
