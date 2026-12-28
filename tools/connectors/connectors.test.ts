import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { github, githubUser, arcane, todoist, json } from "./adapters.ts";
import { library, webhook } from "./example/library.ts";
import { sync, validateConfig, type Connector } from "./sdk.ts";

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

test("only Arcane accepts canonical private IPv4 origins over HTTP", () => {
  const check = (origin: string, module = arcane) => validateConfig(module, { account: "lab", origin, token });
  for (const ip of ["10.0.0.1", "192.168.0.2", "172.16.0.1", "172.31.255.254"]) {
    const origin = "http://" + ip + ":3552";
    assert.equal(check(origin), origin);
    assert.throws(() => check(origin, json("/items.json")));
  }
  for (const host of ["172.15.0.1", "172.32.0.1", "192.169.0.1", "10.0.0.1.example", "10.1",
    "127.0.0.1", "169.254.169.254", "10.0.0.1/", "user@10.0.0.1", "10.0.0.1?x", "[::1]"]) {
    assert.throws(() => check("http://" + host));
  }
});

test("Arcane sends the password once and uses only the access token for reads", async () => {
  const config = { account: "lab", origin: "http://192.168.1.2:3552", username: "reader", token };
  const paths: string[] = [];
  const read = (login: Response, name = "local") => Array.fromAsync(sync(arcane, config, async (input, options) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    assert.equal(url.origin, config.origin);
    assert.equal(options?.redirect, "error");
    assert.equal(options?.credentials, "omit");
    const headers = new Headers(options?.headers);
    assert.equal(headers.has("X-Api-Key"), false);
    if (url.pathname === "/api/auth/login") {
      assert.equal(options?.method, "POST");
      assert.equal(headers.has("Authorization"), false);
      assert.deepEqual(JSON.parse(String(options.body)), { username: "reader", password: token });
      return login;
    }
    assert.equal(options?.method, "GET");
    assert.equal(headers.get("Authorization"), "Bearer access.fixture");
    return Response.json(url.pathname === "/api/app/version" ? { currentVersion: "3" } :
      { data: [{ id: 1, name, connected: false }], pagination: { hasNextPage: false } });
  }));
  const success = () => Response.json({ success: true, data: {
    success: true, status: "authenticated", token: "access.fixture", refreshToken: "refresh.fixture",
  } });
  assert.equal((await read(success())).length, 1);
  assert.deepEqual(paths, ["/api/auth/login", "/api/app/version", "/api/agents"]);
  for (const value of [token, "access.fixture", "refresh.fixture"]) await assert.rejects(read(success(), value), /reflected/);
  for (const response of [Response.redirect(origin), new Response(null, { status: 401 }),
    Response.json({ data: { status: "mfa_required" } })]) {
    paths.length = 0;
    await assert.rejects(read(response), /Authentication failed/);
    assert.deepEqual(paths, ["/api/auth/login"]);
  }
});

test("GitHub public username sync works without a token and Arcane emits clickable service URLs", async () => {
  const gh = githubUser("palermostest25", false);
  const ghEvents = await Array.fromAsync(
    sync(gh, { account: "pub" }, async (input) => {
      const u = new URL(String(input));
      if (u.pathname === "/users/palermostest25/starred") {
        return Response.json([{ id: 42, full_name: "org/pdf-tool", description: "PDF toolkit", private: false }]);
      }
      return Response.json([]);
    }),
  );
  assert.equal(ghEvents.length, 1);
  assert.match(ghEvents[0].text, /https:\/\/github\.com\/org\/pdf-tool/);

  const page = (...data: unknown[]) => ({ data, pagination: { hasNextPage: false } });
  const arcaneEvents = await collect(arcane, [
    { currentVersion: "3.2.0" },
    page({ id: 0, name: "Arcane", apiUrl: "http://192.168.1.10", status: "online" }),
    page(),
    page({
      id: "pdf1",
      names: ["stirlingpdf"],
      state: "running",
      image: "stirlingtools/stirling-pdf:latest",
      ports: [{ type: "tcp", publicPort: 2071, privatePort: 8080 }],
      labels: { "org.opencontainers.image.title": "Stirling-PDF", "org.opencontainers.image.description": "Locally hosted PDF manipulation tool" },
    }),
  ]);
  assert.match(arcaneEvents[0].text, /http:\/\/192\.168\.1\.10/);
  assert.match(arcaneEvents[1].text, /http:\/\/192\.168\.1\.10:2071/);
  assert.match(arcaneEvents[1].text, /PDF manipulation/);
});

test("only real changes change an item's text", async () => {
  const repo = { id: 1, full_name: "me/app", private: false, pushed_at: "2026-12-16T02:42:37Z" };
  const [starred, own] = await collect(github, [[repo], [repo]]);
  assert.equal(starred.text, "me/app https://github.com/me/app");
  assert.match(own.text, /\nLast push: 2026-12$/);

  const page = (...data: unknown[]) => ({ data, pagination: { hasNextPage: false } });
  const container = async (id: string, ports: unknown[]) => (await collect(arcane, [
    { currentVersion: "3" }, page({ id: 0, name: "Home", apiUrl: origin }), page(),
    page({ id, names: ["/shop.db-1"], ports }),
  ]))[1];
  const port = (publicPort: number, privatePort: number) => ({ publicPort, privatePort });
  const before = await container("aaa", [port(9000, 80), port(443, 443), { privatePort: 2019 }]);
  const after = await container("bbb", [{ privatePort: 2019 }, port(9000, 80), port(443, 443)]);
  assert.match(before.text, /Ports: 443:443, 2019, 9000:80/);
  assert.equal(after.text, before.text);
  assert.equal(before.externalId, "containers:0:shop.db-1");
  assert.equal(after.externalId, before.externalId);
  assert.equal(before.was, "containers:0:aaa");
});
