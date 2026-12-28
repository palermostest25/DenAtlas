import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { gitlab, gitea, linkwarden, raindrop, paperless, homeassistant } from "./inventory.ts";
import { sync, validateConfig, type Connector } from "./sdk.ts";

const origin = "https://fixture.invalid";
const token = "fixture-secret";
const url = "https://example.org/item";
const project = { id: 3, visibility: "public", web_url: url, path_with_namespace: "a/b", owner: token };
const repo = { id: 1, private: false, internal: false, html_url: url, full_name: "a/b", clone_url: token };
const bookmark = { _id: 2, title: "Read", link: url, note: token };

const fixtures: [Connector, string, string[], unknown[], string, string][] = [
  [gitlab, "Bearer", [1, 2].map(page => `/api/v4/projects?membership=true&visibility=public&order_by=id&per_page=100&page=${page}`),
    [Array(100).fill({ ...project, visibility: "internal", description: token }), [project]], "3", url + "\na/b"],
  [gitea, "token", [1, 2, 3].map(page => `/api/v1/user/repos?page=${page}&limit=50`),
    [[{ ...repo, id: 2, private: true }, { ...repo, id: 3, internal: true }], [repo], []], "1", url + "\na/b"],
  [linkwarden, "Bearer", ["/api/v1/links", "/api/v1/links?cursor=4", "/api/v1/links?cursor=1"],
    [{ response: [{ id: 5, url: "javascript:bad" }, { id: 4, url: null }] },
      { response: [{ id: 3, url, name: "Read", textContent: token }, { id: 1, url: "https://user@example.org" }] },
      { response: [] }], "3", url + "\nRead"],
  [raindrop, "Bearer", [0, 1].map(page => `/rest/v1/raindrops/0?page=${page}&perpage=50`),
    [{ result: true, items: Array(50).fill({ ...bookmark, link: "file:///secret" }) }, { result: true, items: [bookmark] }], "2", url + "\nRead"],
  [paperless, "Token", [1, 2].map(page => `/api/documents/?fields=id%2Ctitle&page=${page}`),
    [{ results: [{ id: 3, title: "Receipt", content: token }], next: "https://other.invalid/admin" }, { results: [], next: null }], "3", "Receipt"],
  [homeassistant, "Bearer", ["/api/states"],
    [[{ entity_id: "light.hall", state: token, attributes: { friendly_name: "Hall", location: token } },
      { entity_id: "light.attic", attributes: {} }, { entity_id: "sensor.power", attributes: { friendly_name: "Power" } }]],
    "light", "Home Assistant lights\n- Hall\n- light.attic"],
];

for (const [module, scheme, paths, responses, externalId, text] of fixtures) {
  test(`${module.id} CLI authentication, pagination and field selection`, () => {
    const prefix = module.id.toUpperCase();
    const mock = `
      import assert from "node:assert/strict";
      const paths = ${JSON.stringify(paths)}, responses = ${JSON.stringify(responses)};
      globalThis.fetch = async (url, options) => {
        assert.equal(url.origin, "${module === raindrop ? "https://api.raindrop.io" : origin}");
        assert.equal(url.pathname + url.search, paths.shift());
        assert.equal(options.method, "GET");
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.get("Authorization"), "${scheme} ${token}");
        return Response.json(responses.shift());
      };
      process.on("exit", () => assert.equal(paths.length, 0));
    `;
    const result = spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(mock), "cli.ts", module.id, "demo"], {
      cwd: import.meta.dirname, encoding: "utf8", env: { [prefix + "_ORIGIN"]: origin, [`DENATLAS_${prefix}_TOKEN`]: token },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { source: module.id + ":demo", externalId, text });
  });

  test(`${module.id} enforces origin, token and exact path`, async () => {
    const config = { account: "demo", origin: module.origin ?? origin, token };
    assert.throws(() => validateConfig(module, { ...config, token: "" }), /credential/);
    assert.throws(() => validateConfig(module, { ...config, origin: "http://192.0.2.1" }));
    assert.throws(() => validateConfig(module, { ...config, origin: module === raindrop ? origin : undefined }));
    const path = paths[0].split("?")[0];
    for (const other of [path + "/admin", "/admin", "//other.invalid" + path]) {
      await assert.rejects(Array.fromAsync(sync({ ...module, async *sync(host) { await host.get(other); yield* module.sync(host); } }, config, async () => assert.fail())), /Route not allowed/);
    }
  });
}

test("rejects stalled cursors, failed responses and malformed entity IDs", async () => {
  const cases: [Connector, unknown][] = [
    [linkwarden, { response: [{ id: 3, url }] }],
    [gitea, [repo]],
    [raindrop, { result: false, items: [] }],
    [paperless, { results: [], next: "more" }],
    [homeassistant, [{ entity_id: "light.hall.bad", attributes: {} }]],
  ];
  for (const [module, body] of cases) {
    await assert.rejects(Array.fromAsync(sync(module, { account: "demo", origin: module.origin ?? origin, token }, async () => Response.json(body))), /Invalid|Repeated/);
  }
});
