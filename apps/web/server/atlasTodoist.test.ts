import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { capture } from "@karakeep/db/atlas";
import { getInMemoryDB } from "@karakeep/db/drizzle";
import { users } from "@karakeep/db/schema";
import type { AuthedContext } from "@karakeep/trpc";

import { options } from "./atlasModels";

const BASE_URL = "https://atlas.test";
const CONNECT = `${BASE_URL}/api/atlas/todoist`;

interface Task {
  id: string;
  content: string;
  description?: string;
  project_id?: string;
  labels?: string[];
  priority?: number;
  due?: { date: string; string: string } | null;
  added_at?: string;
}

/** Stands in for Todoist, down to refresh tokens that only work once. */
function fakeTodoist() {
  const state = {
    tasks: [
      { id: "t1", content: "Watch the Lucid video", labels: ["watch"] },
      {
        id: "t2",
        content: "Book dentist",
        priority: 4,
        due: { date: "2026-12-28", string: "today" },
      },
      { id: "t3", content: "Call dentist back" },
    ] as Task[],
    closed: [] as string[],
    access: "",
    refresh: "",
    issued: 0,
    refreshes: 0,
    verifiers: [] as (string | null)[],
    readOnly: false,
  };
  function issue() {
    state.issued++;
    state.access = `access-${state.issued}`;
    state.refresh = `refresh-${state.issued}`;
    return Response.json({
      access_token: state.access,
      refresh_token: state.refresh,
      token_type: "Bearer",
      expires_in: 3600,
    });
  }
  async function handle(url: URL, init: RequestInit = {}) {
    if (url.pathname === "/oauth/register")
      return Response.json({ client_id: "tdd_1" }, { status: 201 });
    if (url.pathname === "/oauth/access_token") {
      const form = init.body as URLSearchParams;
      if (form.get("grant_type") === "authorization_code") {
        state.verifiers.push(form.get("code_verifier"));
        return form.get("code") === "good"
          ? issue()
          : Response.json({ error: "bad_authorization_code" }, { status: 400 });
      }
      state.refreshes++;
      if (form.get("refresh_token") !== state.refresh)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      return issue();
    }
    const token = new Headers(init.headers).get("authorization");
    if (token !== `Bearer ${state.access}`)
      return Response.json({}, { status: 401 });
    if (state.readOnly && init.method === "POST")
      return Response.json({}, { status: 403 });
    const path = url.pathname.replace("/api/v1", "");
    if (path === "/projects")
      return Response.json({ results: [{ id: "p1", name: "Films" }] });
    if (path === "/tasks/filter") {
      const query = url.searchParams.get("query")!;
      if (query === "nonsense(") return Response.json({}, { status: 400 });
      const words = [...query.matchAll(/search: (\S+)/g)].map((m) => m[1]);
      return Response.json({
        results: state.tasks.filter((task) =>
          words.length
            ? words.some((word) => task.content.toLowerCase().includes(word))
            : task.due?.string === query,
        ),
        next_cursor: null,
      });
    }
    const body = init.body ? JSON.parse(init.body as string) : {};
    if (path === "/tasks" && init.method === "POST") {
      const task = {
        id: `n${state.tasks.length}`,
        ...body,
        due: body.due_string
          ? { date: "2026-12-29", string: body.due_string }
          : null,
      };
      state.tasks.push(task);
      return Response.json(task);
    }
    if (path === "/tasks")
      return Response.json({ results: state.tasks, next_cursor: null });
    const [, id, action] = /^\/tasks\/(\w+)(?:\/(\w+))?$/.exec(path)!;
    if (action) {
      state.closed.push(`${action} ${id}`);
      return new Response(null, { status: 204 });
    }
    const task = state.tasks.find((task) => task.id === id);
    return task
      ? Response.json(Object.assign(task, body))
      : Response.json({}, { status: 404 });
  }
  return { state, handle };
}

async function setup() {
  vi.resetModules();
  vi.stubEnv("DATA_DIR", mkdtempSync(join(tmpdir(), "denatlas-todoist-")));
  vi.stubEnv("NEXTAUTH_URL", BASE_URL);
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-test-secret-test-secret");
  const db = getInMemoryDB(true);
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: "a@example.com", role: "admin" })
    .returning();
  const ctx = {
    db,
    user,
    req: { ip: null },
    auth: {
      type: "apiKey",
      keyId: "app",
      scopes: ["atlas:read", "atlas:readwrite", "bookmarks:read"],
    },
  } as unknown as AuthedContext;

  const todoist = fakeTodoist();
  const model = vi.fn<(system: string, payload: string) => string>();
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host === "api.todoist.com") return todoist.handle(url, init);
      const [system, payload] = JSON.parse(init!.body as string).messages;
      return Response.json({
        choices: [
          { message: { content: model(system.content, payload.content) } },
        ],
      });
    },
  );

  const session = { current: { ...ctx, auth: { type: "session" } } as unknown };
  vi.doMock("@/server/api/client", () => ({
    createContextFromRequest: async () => session.current,
  }));
  const route = await import("@/app/api/atlas/todoist/route");
  const { handleAtlasRequest } = await import("./atlasApi");
  const { save, settings, publicSettings } = await import("./atlasSetup");
  const lib = await import("./atlasTodoist");

  function visit(query = "", cookie = "") {
    return route.GET(
      new NextRequest(CONNECT + query, {
        headers: { host: "atlas.test", ...(cookie ? { cookie } : {}) },
      }),
    );
  }

  /** Follows the link, allows DenAtlas on Todoist and comes back. */
  async function connect(code = "good") {
    const start = await visit();
    const cookie = start.headers.get("set-cookie")!.split(";")[0];
    const authorize = new URL(start.headers.get("location")!);
    const state = authorize.searchParams.get("state");
    const back = await visit(`?code=${code}&state=${state}`, cookie);
    return { authorize, cookie, back: back.headers.get("location") };
  }

  async function api(method: string, query: string, body?: unknown) {
    const response = await handleAtlasRequest(
      new Request(`${BASE_URL}/api/atlas${query}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      }),
      ctx,
    );
    return { status: response.status, body: await response.json() };
  }

  /** Asks the Ask box, with the model planning `plan` and then answering. */
  async function ask(question: string, plan: unknown, answer = "Here [1]") {
    save(user.id, "assistant", {
      origin: "https://model.example/v1",
      detail: "fixture",
      key: "model-key",
      options: options.parse({ home: true, scope: env.scope }),
    });
    model.mockReset();
    model.mockReturnValueOnce(JSON.stringify(plan)).mockReturnValue(answer);
    return (await api("POST", "?ask", { question })).body;
  }

  return {
    ctx,
    scope: "personal" as "personal" | "all",
    owner: user.id,
    db,
    session,
    todoist: todoist.state,
    model,
    lib,
    visit,
    connect,
    api,
    ask,
    save,
    settings,
    publicSettings,
  };
}

let env: Awaited<ReturnType<typeof setup>>;

beforeEach(async () => {
  env = await setup();
});
afterEach(() => {
  vi.doUnmock("@/server/api/client");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("connecting", () => {
  test("signs in with one link and keeps the login private", async () => {
    const { authorize, back } = await env.connect();
    expect(authorize.origin).toBe("https://app.todoist.com");
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      client_id: "tdd_1",
      redirect_uri: CONNECT,
      scope: "data:read_write",
      code_challenge_method: "S256",
    });
    expect(back).toBe(`${BASE_URL}/admin/setup?todoist=connected`);
    expect(env.lib.todoistConnected(env.owner)).toBe(true);
    expect(JSON.stringify(env.publicSettings(env.owner))).not.toMatch(
      /access-1|refresh-1/,
    );
  });

  test("refuses a code this browser didn't ask for, or that Todoist rejects", async () => {
    const { cookie } = await env.connect("bad");
    for (const [query, sent] of [
      ["?code=good&state=forged", cookie],
      ["?code=good&state=x", ""],
      ["?error=access_denied&state=x", cookie],
    ])
      expect((await env.visit(query, sent)).headers.get("location")).toBe(
        `${BASE_URL}/admin/setup?todoist=failed`,
      );
    expect(env.lib.todoistConnected(env.owner)).toBe(false);
  });

  test("asks a signed-out visitor to sign in, and ignores anyone but the owner", async () => {
    env.session.current = { user: null, auth: null };
    expect((await env.visit()).headers.get("location")).toBe(
      `${BASE_URL}/signin?redirectUrl=%2Fapi%2Fatlas%2Ftodoist`,
    );
    env.session.current = {
      user: { ...env.ctx.user, role: "user" },
      auth: { type: "session" },
    };
    expect((await env.visit()).headers.get("location")).toBe(`${BASE_URL}/`);
  });

  test("shares one refresh between requests, and recovers from a refused token", async () => {
    await env.connect();
    const login = JSON.parse(env.settings(env.owner).todoist!.key);
    env.save(env.owner, "todoist", {
      origin: "",
      detail: "",
      key: JSON.stringify({ ...login, expires: 0 }),
    });
    await Promise.all([1, 2, 3].map(() => env.lib.findTodos(env.owner)));
    expect(env.todoist.refreshes).toBe(1);

    env.todoist.access = "revoked-early";
    expect((await env.lib.findTodos(env.owner)).todos).toHaveLength(3);
    expect(env.todoist.refreshes).toBe(2);

    env.todoist.access = env.todoist.refresh = "gone";
    await expect(env.lib.findTodos(env.owner)).rejects.toThrow(
      /connecting again/,
    );
  });

  test("works with a pasted API token, and explains read-only access", async () => {
    env.todoist.access = "pasted";
    env.save(env.owner, "todoist", { origin: "", detail: "", key: "pasted" });
    env.todoist.readOnly = true;
    expect((await env.api("GET", "?todos")).body.todos).toHaveLength(3);
    const refused = await env.api("POST", "?todos", { title: "Buy milk" });
    expect(refused.status).toBe(502);
    expect(refused.body.error).toContain("Full access");
  });

  test("isn't copied into the atlas by a sync", async () => {
    await env.connect();
    const { importSingleSource, syncAllSources } = await import("./atlasSync");
    await expect(
      importSingleSource(
        env.db.$client,
        env.owner,
        "todoist",
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    const { results } = await syncAllSources(env.db.$client, env.owner);
    expect(results.map((result) => result.name)).not.toContain("todoist");
  });
});

describe("the Ask box", () => {
  beforeEach(async () => {
    await env.connect();
  });

  test("adds a to-do instead of answering", async () => {
    const reply = await env.ask("add watch dune to my films list tomorrow", {
      terms: ["dune"],
      todo: {
        action: "add",
        text: "Watch Dune",
        due: "tomorrow",
        project: "films",
      },
    });
    expect(reply).toMatchObject({
      todo: "added",
      records: [
        {
          title: "Watch Dune",
          url: "https://app.todoist.com/app/task/n3",
          facts: { due: "tomorrow" },
        },
      ],
    });
    expect(env.todoist.tasks.at(-1)).toMatchObject({ project_id: "p1" });
    expect(env.model).toHaveBeenCalledTimes(1);
  });

  test("ticks off only what it can identify", async () => {
    const done = (text: string) =>
      env.ask("done", { terms: ["done"], todo: { action: "complete", text } });
    expect(await done("dentist")).toMatchObject({
      todo: "unclear",
      records: [{ title: "Book dentist" }, { title: "Call dentist back" }],
    });
    expect(await done("swimming")).toMatchObject({
      todo: "not_found",
      records: [],
    });
    expect(env.todoist.closed).toEqual([]);
    expect(await done("book dentist")).toMatchObject({ todo: "completed" });
    expect(env.todoist.closed).toEqual(["close t2"]);
  });

  test("answers from the list, even if the filter isn't valid", async () => {
    const reply = await env.ask("what's due today?", {
      terms: ["due"],
      todo: { action: "find", filter: "today" },
    });
    expect(reply.answer).toBe("Here [1]");
    expect(reply.records).toMatchObject([
      { title: "Book dentist", facts: { due: "today", priority: "1" } },
    ]);
    const invalid = await env.ask("dentist stuff?", {
      terms: ["dentist"],
      todo: { action: "find", filter: "nonsense(", text: "dentist" },
    });
    expect(invalid.records).toHaveLength(2);
  });

  test("mixes related to-dos into an ordinary answer", async () => {
    capture(env.db.$client, env.owner, {
      requestId: crypto.randomUUID(),
      source: "Manual",
      text: "Lucid https://example.org/lucid\nDims macOS displays",
    });
    const reply = await env.ask("what was lucid?", { terms: ["lucid"] });
    expect(
      reply.records.map((record: { source: string }) => record.source),
    ).toEqual(["Manual", "Todoist"]);
    expect(reply.todo).toBeUndefined();
  });

  test("says when Todoist needs connecting again", async () => {
    env.todoist.access = env.todoist.refresh = "gone";
    const reply = await env.ask("add milk", {
      terms: ["milk"],
      todo: { action: "add", text: "Buy milk" },
    });
    expect(reply.answer).toContain(CONNECT);
  });
});

test("lists everything in a group, however many answers usually show", async () => {
  for (let i = 0; i < 40; i++)
    capture(env.db.$client, env.owner, {
      requestId: crypto.randomUUID(),
      source: "proxmox:primary",
      text: `Machine ${i} https://example.org/${i}`,
    });
  const count = async (intent: string) => {
    const reply = await env.ask("what is on proxmox?", {
      terms: ["machine"],
      sources: ["proxmox:primary"],
      intent,
    });
    return reply.records.length;
  };
  env.scope = "all";
  expect(await count("list")).toBe(40);
  expect(await count("lookup")).toBe(5);
});

test("without Todoist, the planner never hears about to-dos", async () => {
  const reply = await env.ask("add milk", {
    terms: ["milk"],
    todo: { action: "add", text: "Buy milk" },
  });
  expect(env.model.mock.calls[0][0]).not.toContain("Todoist");
  expect(reply.todo).toBeUndefined();
  expect(env.todoist.tasks).toHaveLength(3);
});

describe("connected apps", () => {
  async function rpc(method: string, params = {}) {
    const { serveAtlasMcp } = await import("./atlasMcp");
    const response = await serveAtlasMcp(
      new Request(`${BASE_URL}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      env.ctx,
      "app",
    );
    const text = await response.text();
    return JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text).result;
  }
  async function call(name: string, args = {}) {
    const result = await rpc("tools/call", { name, arguments: args });
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  }
  const names = async () =>
    (await rpc("tools/list")).tools.map((tool: { name: string }) => tool.name);

  test("get to-do tools once Todoist is connected", async () => {
    expect(await names()).not.toContain("add_todo");
    await env.connect();
    expect(await names()).toEqual(
      expect.arrayContaining(["list_todos", "add_todo", "update_todo"]),
    );
    const { instructions } = await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    // ChatGPT may only read this much when it chooses a tool.
    expect(instructions.slice(0, 512)).toContain("add_todo");
  });

  test("read, add, change and complete to-dos", async () => {
    await env.connect();
    expect(await call("list_todos", { filter: "today" })).toEqual({
      todos: [
        {
          todoId: "t2",
          title: "Book dentist",
          url: "https://app.todoist.com/app/task/t2",
          due: "today",
          date: "2026-12-28",
          priority: "1",
        },
      ],
    });
    const { added } = await call("add_todo", {
      title: "Watch [Dune](https://example.org/dune)",
      priority: 1,
    });
    expect(added.title).toBe("Watch Dune");
    expect(env.todoist.tasks.at(-1)!.priority).toBe(4);
    expect(
      await call("add_todo", { title: "x", project: "Nope" }),
    ).toMatchObject({ error: expect.stringContaining("Films") });
    expect(
      await call("update_todo", {
        todoId: "t1",
        title: "Watch it",
        done: true,
      }),
    ).toMatchObject({ updated: { title: "Watch it" }, done: true });
    expect(env.todoist.closed).toEqual(["close t1"]);
  });
});
