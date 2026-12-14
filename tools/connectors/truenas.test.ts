import assert from "node:assert/strict";
import test from "node:test";
import { inventory, scope } from "./truenas.ts";

test("TrueNAS scope is explicit and TLS only", () => {
  const origin = "https://storage.example";
  for (const datasets of [[], ["pool/../other"], ["*"], ["pool/"], [5]]) {
    assert.throws(() => scope(origin, datasets));
  }
  assert.throws(() => scope("http://storage.example", ["pool"]));
  assert.throws(() => scope(origin + "/path", ["pool"]));
  assert.equal(scope(origin, ["pool"]).endpoint, "wss://storage.example/api/current");
});

test("TrueNAS emits only requested filesystem identities and refuses extra rows", async () => {
  const dataset = "pool/music";
  const entry = { id: dataset, mountpoint: "/mnt/pool/music", type: "FILESYSTEM", private: "excluded" };
  const read = (result: unknown) => Array.fromAsync(inventory("lab", "fixture", [dataset], async (method, params) => {
    if (method === "auth.login_with_api_key") return true;
    assert.equal(method, "pool.dataset.query");
    assert.deepEqual(params[0], [["id", "=", dataset]]);
    return result;
  }));
  assert.equal((await read([entry]))[0].text, "TrueNAS filesystem pool/music\n/mnt/pool/music");
  await assert.rejects(read([entry, entry]));
  await assert.rejects(read([{ ...entry, mountpoint: "/mnt/other" }]));
  await assert.rejects(read([]));
});
