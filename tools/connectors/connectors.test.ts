import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { github, arcane, todoist, json } from "./adapters.ts";
import { library, webhook } from "./example/library.ts";
import { sync, type Connector } from "./sdk.ts";

const origin = "https://fixture.invalid";
const token = "fixture-secret";
function collect(module: Connector, responses: unknown[], paths: string[] = []) {
  return Array.fromAsync(sync(module, { account: "first", origin: module.origin ?? origin, token }, async (input, options) => {
    const url = new URL(String(input));
    paths.push(url.pathname + url.search);
    assert.equal(url.origin, module.origin ?? origin);
    assert.equal(options?.redirect, "error");
    assert.equal(options?.method, "GET");
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("Authorization"), module.auth === "bearer" ? `Bearer ${token}` : null);
    assert.equal(headers.get("X-Api-Key"), module.auth === "api-key" ? token : null);
    assert.ok(responses.length);
    const body = responses.shift();
    return body instanceof Response ? body : Response.json(body);
  }));
}

test("GitHub public stars and owned repos, pagination, dedup", async () => {
  const repo = { id: 1, full_name: "example/catalog", private: false };
  const events = await collect(github, [Array(100).fill(repo), [{ ...repo, private: true, id: 2 }], [repo]]);
  assert.deepEqual(events.map((event) => event.externalId), ["starred:1", "repos:1"]);
  assert.equal(events[0].source, "github:first");
});

test("Todoist treats cursor as data and bounds retries", async () => {
  const paths: string[] = [];
  const events = await collect(todoist, [new Response(null, { status: 429, headers: { "Retry-After": "0" } }),
    { results: [{ id: "abc", content: "Read", due: { date: "2026-01-01" } }], next_cursor: "&redirect=/" }, { results: [] }], paths);
  assert.match(paths[2], /cursor=%26redirect%3D%2F/);
  assert.match(events[0].text, /2026-01-01/);
  await assert.rejects(collect(todoist, [new Response(token, { status: 401 })]), /^Error: Provider HTTP 401$/);
});

test("Arcane scopes child IDs by agent and excludes config, commands and unapproved labels", async () => {
  const page = (...data: unknown[]) => ({ data, pagination: { hasNextPage: false } });
  const containers = page({ id: "one", names: ["web"], state: "stopped", command: token, labels: { password: token } });
  const events = await collect(arcane, [{ currentVersion: "3" }, page({ id: 0, name: "local" }, { id: 1, name: "agent" }),
    page({ id: "demo", name: "app", envContent: token }), containers, page(), containers]);
  assert.equal(events.length, 5);
  assert.match(events[4].text, /stopped/);
  await assert.rejects(collect(arcane, [{}, page({ id: "../escape" })]), /Invalid ID/);
});

test("JSON mapping and scoped transport reject escape, oversized pages and reflected keys", async () => {
  const feed = json("/items.json");
  assert.equal((await collect(feed, [[{ id: 1, title: "Example", secret: token }]]))[0].text, "Example");
  for (const path of ["//other.invalid", "/admin", "/../items.json"]) {
    await assert.rejects(collect({ ...feed, async *sync(host) { await host.get(path); } }, []), /Route not allowed/);
  }
  await assert.rejects(collect(feed, [[{ id: 1, title: token }]]), /reflected/);
  await assert.rejects(collect(feed, [new Response("a".repeat(8388609))]), /too large/);
});

test("standalone extension emits JSONL with no registry change; authenticated webhook", () => {
  const book = { isbn: "123", title: "Atlas" };
  const body = Buffer.from(JSON.stringify({ time: Date.now(), id: 1, book }));
  assert.throws(() => webhook(body, "0".repeat(64), token));
  const signed = webhook(body, createHmac("sha256", token).update(body).digest("hex"), token);
  const result = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(`globalThis.fetch = async url => Response.json({ books: [{isbn:'123',title:'Atlas'}], more: url.searchParams.get('page') === '1' })`)}`, "example/library.ts"],
    { cwd: import.meta.dirname, encoding: "utf8", env: { LIBRARY_ORIGIN: origin } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ...signed.item, source: "library:local" });
});
