import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  capture,
  changeItem,
  itemState,
  queryDatabase,
  saveStructure,
} from "@karakeep/db/atlas";
import { getInMemoryDB } from "@karakeep/db/drizzle";
import { users } from "@karakeep/db/schema";

import { ruleProblem } from "@/lib/todoistRules";
import type { Rule } from "./atlasTodoistRules";

vi.mock("@karakeep/shared-server", async (original) => {
  const actual = await original<typeof import("@karakeep/shared-server")>();
  const queue = { enqueue: vi.fn(async () => undefined) };
  return {
    ...actual,
    LinkCrawlerQueue: queue,
    LowPriorityCrawlerQueue: queue,
    OpenAIQueue: queue,
    RuleEngineQueue: queue,
    triggerSearchReindex: vi.fn(async () => undefined),
  };
});

interface Task {
  id: string;
  content: string;
  description?: string;
  project_id: string;
  section_id?: string | null;
  parent_id?: string | null;
  labels?: string[];
  priority?: number;
  due?: { date: string; is_recurring?: boolean } | null;
  updated_at?: string;
}
interface Comment {
  id: string;
  content: string;
  posted_at: string;
  file_attachment?: Record<string, string> | null;
}

const LONG_AGO = "2026-01-02T03:04:05Z";

/** Stands in for Todoist, one result per page so every page is asked for. */
function fakeTodoist() {
  const state = {
    user: "u1",
    tasks: new Map<string, Task>(),
    comments: new Map<string, Comment[]>(),
    projects: [
      { id: "home", name: "Home" },
      { id: "inbox", name: "Inbox", inbox_project: true },
      { id: "team", name: "Team", is_shared: true },
    ] as Record<string, unknown>[],
    sections: [
      { id: "add", name: "Add to Atlas", project_id: "home" },
      { id: "virtual", name: "Virtual", project_id: "home" },
      { id: "videos", name: "Videos", project_id: "home" },
    ],
    labels: [{ id: "l1", name: "denatlas" }],
    /** What changed since the last sync. */
    changed: new Set<string>(),
    closed: [] as string[],
    writes: [] as string[],
    syncs: [] as string[],
    /** Runs before a request is answered, and may answer it instead. */
    hook: null as
      | ((method: string, path: string) => Response | void | Promise<void>)
      | null,
  };
  async function handle(url: URL, init: RequestInit = {}) {
    const path = url.pathname.replace("/api/v1", "");
    const method = init.method ?? "GET";
    const instead = await state.hook?.(method, path);
    if (instead) return instead;
    const page = (all: unknown[]) => {
      const start = Number(url.searchParams.get("cursor") ?? 0);
      return Response.json({
        results: all.slice(start, start + 1),
        next_cursor: start + 1 < all.length ? String(start + 1) : null,
      });
    };
    if (path === "/user")
      return Response.json({ id: state.user, joined_at: LONG_AGO });
    if (path === "/projects") return page(state.projects);
    if (path === "/sections") return page(state.sections);
    if (path === "/labels") return page(state.labels);
    if (path === "/comments")
      return page(
        // Newest first, since the order isn't promised.
        [
          ...(state.comments.get(url.searchParams.get("task_id")!) ?? []),
        ].reverse(),
      );
    if (path === "/sync") {
      const { sync_token } = JSON.parse(init.body as string);
      state.syncs.push(sync_token);
      const items = [...state.changed].map((id) => ({ id }));
      state.changed.clear();
      return Response.json({
        sync_token: `s${state.syncs.length}`,
        full_sync: sync_token === "*",
        items,
      });
    }
    if (path === "/tasks") {
      const parent = url.searchParams.get("parent_id");
      return page(
        [...state.tasks.values()].filter(
          (task) => !parent || task.parent_id === parent,
        ),
      );
    }
    const [, id, action] = /^\/tasks\/(\w+)(?:\/(\w+))?$/.exec(path)!;
    if (method === "POST") {
      state.writes.push(path);
      if (action === "close") {
        state.closed.push(id);
        state.tasks.delete(id);
      }
      return new Response(null, { status: 204 });
    }
    const task = state.tasks.get(id);
    return task ? Response.json(task) : Response.json({}, { status: 404 });
  }
  return { state, handle };
}

const PAGES: Record<string, { title: string; site?: string }> = {
  "https://whisperweb.app/": {
    title: "Whisper Web: Free Online Speech to Text",
    site: "Whisper Web",
  },
  "https://bikes.example/": { title: "Bike City" },
  "https://renamer.example/app/": { title: "Renamer for Mac" },
  "https://echo.example/": { title: "Echo" },
  "https://mirror.example/": { title: "MirrorThing" },
};

async function setup() {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-30T10:00Z") });
  vi.stubEnv("DATA_DIR", mkdtempSync(join(tmpdir(), "denatlas-import-")));
  vi.stubEnv("NEXTAUTH_URL", "https://atlas.test");
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-test-secret-test-secret");
  const db = getInMemoryDB(true);
  const [user, other] = await db
    .insert(users)
    .values([
      { name: "Owner", email: "a@example.com", role: "admin" },
      { name: "Other", email: "b@example.com", role: "admin" },
    ])
    .returning();
  const todoist = fakeTodoist();
  const fetched: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "api.todoist.com") return todoist.handle(url, init);
    fetched.push(url.href);
    if (url.host === "formulae.brew.sh")
      return url.pathname.endsWith("/cask/renamer.json")
        ? Response.json({
            name: ["Renamer"],
            desc: "Batch rename files",
            homepage: "https://renamer.example/app/",
          })
        : Response.json({}, { status: 404 });
    if (url.host === "api.github.com") {
      const vague = /^vague/i.test(url.searchParams.get("q")!);
      return Response.json({
        items: vague
          ? ["one", "two"].map((who) => ({
              name: "Vague",
              full_name: `${who}/Vague`,
              html_url: `https://github.com/${who}/Vague`,
              stargazers_count: 500,
            }))
          : [],
      });
    }
    throw new Error(`Unexpected request to ${url.host}`);
  });
  vi.doMock("@karakeep/shared-server/network", () => ({
    fetchWithProxy: async (url: string) => {
      fetched.push(url);
      const page = PAGES[url];
      return new Response(
        page
          ? `<title>${page.title}</title><meta property="og:site_name" content="${page.site ?? ""}">`
          : "",
        {
          status: page ? 200 : 404,
          headers: { "content-type": "text/html" },
        },
      );
    },
  }));
  const { save } = await import("./atlasSetup");
  save(user.id, "todoist", { origin: "", detail: "", key: "todoist-token" });
  const engine = await import("./atlasTodoistImport");
  const rules = await import("./atlasTodoistRules");
  const repair = await import("./atlasTodoistRepair");

  const map = {
    projects: todoist.state.projects as never,
    sections: todoist.state.sections,
    labels: todoist.state.labels,
  };
  const config = { ...rules.suggestConfig("u1", map), grace: 45 };
  engine.saveConfig(db, user.id, config);

  function add(task: Partial<Task> & { id: string; content: string }) {
    todoist.state.tasks.set(task.id, {
      project_id: "home",
      section_id: "add",
      updated_at: LONG_AGO,
      ...task,
    });
    todoist.state.changed.add(task.id);
  }
  function comment(taskId: string, content: string, extra = {}) {
    const all = todoist.state.comments.get(taskId) ?? [];
    all.push({
      id: `c${all.length}`,
      content,
      posted_at: new Date(Date.parse(LONG_AGO) + all.length * 1000).toJSON(),
      ...extra,
    });
    todoist.state.comments.set(taskId, all);
    todoist.state.changed.add(taskId);
  }
  /** Checks as the timer would, letting the given time pass each round. */
  async function run(rounds = 1, seconds = 120) {
    for (let i = 0; i < rounds; i++) {
      await engine.runImport(db, user.id);
      vi.setSystemTime(Date.now() + seconds * 1000);
    }
  }
  const status = () => engine.importStatus(db, user.id);
  const row = (taskId: string) =>
    db.$client
      .prepare("SELECT * FROM atlasTodoistTasks WHERE owner=? AND taskId=?")
      .get(user.id, taskId) as Record<string, string> | undefined;
  const items = () =>
    queryDatabase(db.$client, user.id, { limit: 100 }).records.map(
      ({ evidenceId, title, url }) => ({
        title,
        url,
        why: itemState(db.$client, user.id, evidenceId!)?.why ?? null,
      }),
    );
  const on = (existing: "include" | "future" = "include") =>
    engine.enableImport(db, user.id, existing);
  return {
    db,
    owner: user.id,
    other: other.id,
    todoist: todoist.state,
    fetched,
    engine,
    rules,
    repair,
    config,
    map,
    save,
    add,
    comment,
    run,
    status,
    row,
    items,
    on,
  };
}

let env: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => {
  env.engine.disableImport(env.db, env.owner);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("importing", () => {
  test("saves the link, keeps the comment and ticks the task off once", async () => {
    env.add({ id: "t1", content: "Speech tool" });
    env.comment("t1", "this was another good one https://whisperweb.app/");
    await env.on();
    await env.run(2);
    expect(env.items()).toEqual([
      {
        title: "Whisper Web",
        url: "https://whisperweb.app/",
        why: "this was another good one",
      },
    ]);
    expect(env.todoist.closed).toEqual(["t1"]);
    expect(env.row("t1")).toMatchObject({ status: "done", reason: null });
    // The same change arriving again does nothing.
    env.todoist.changed.add("t1");
    await env.run(2);
    expect(env.todoist.closed).toEqual(["t1"]);
    expect(env.items()).toHaveLength(1);
  });

  test("reads every page of comments", async () => {
    env.add({ id: "t1", content: "Something for bikes" });
    for (let i = 1; i <= 10; i++) env.comment("t1", `Thought ${i}`);
    env.comment("t1", "[here](https://bikes.example/?utm_source=x)");
    await env.on();
    await env.run();
    const [item] = env.items();
    expect(item.url).toBe("https://bikes.example/");
    expect(item.why).toMatch(/^Thought 1\nThought 2\n[^]*Thought 10/);
  });

  test("looks up a name that has no link, sending only the name", async () => {
    env.add({
      id: "t1",
      content: "Test Renamer for macOS batch renaming",
      description: "Try it on the holiday photos first.",
    });
    await env.on();
    await env.run();
    expect(env.items()).toMatchObject([
      { title: "Renamer", url: "https://renamer.example/app/" },
    ]);
    expect(env.fetched.join()).not.toMatch(/holiday|photos|batch/);
    expect(env.todoist.closed).toEqual(["t1"]);
  });

  test("asks when a name could be two things, and saves the choice", async () => {
    env.add({ id: "t1", content: "Try Vague" });
    await env.on();
    await env.run(3);
    const [task] = (await env.status()).review;
    expect(task.plan?.questions).toMatchObject([
      {
        code: "several",
        name: "Vague",
        candidates: [
          { url: "https://github.com/one/Vague" },
          { url: "https://github.com/two/Vague" },
        ],
      },
    ]);
    expect(env.items()).toEqual([]);
    expect(env.todoist.closed).toEqual([]);

    const decision = env.engine.decisionSchema.parse({
      resources: [{ title: "Vague", url: "https://github.com/two/Vague" }],
    });
    env.engine.reviewTask(env.db, env.owner, "t1", {
      action: "save",
      decision,
    });
    await env.run();
    expect(env.items()).toMatchObject([
      { title: "Vague", url: "https://github.com/two/Vague" },
    ]);
    expect(env.todoist.closed).toEqual(["t1"]);
  });

  test("keeps an idea as a note once the owner says so", async () => {
    env.add({ id: "t1", content: "Check whether the shed needs a new roof" });
    await env.on();
    await env.run();
    expect((await env.status()).review[0].plan?.questions[0].code).toBe(
      "no_name",
    );
    env.engine.reviewTask(env.db, env.owner, "t1", {
      action: "save",
      decision: env.engine.decisionSchema.parse({
        note: "The shed may need a new roof",
        complete: false,
      }),
    });
    await env.run(2);
    expect(env.items()).toMatchObject([
      { title: "The shed may need a new roof", url: null },
    ]);
    expect(env.row("t1")?.status).toBe("kept");
    expect(env.todoist.writes).toEqual([]);
  });

  test("adds to what is already saved instead of saving it again", async () => {
    capture(env.db.$client, env.owner, {
      requestId: crypto.randomUUID(),
      text: "Whisper https://whisperweb.app",
      why: "From a friend",
      source: "Notes",
    });
    env.add({ id: "t1", content: "Speech tool https://whisperweb.app/" });
    env.comment("t1", "THIS IS THE BEST ONE");
    await env.on();
    await env.run();
    const [item, ...more] = env.items();
    expect(more).toEqual([]);
    expect(item.why).toBe("From a friend\nTHIS IS THE BEST ONE");
    expect(
      queryDatabase(env.db.$client, env.owner, { q: "best preferred" }).records,
    ).toHaveLength(1);
    expect(env.todoist.closed).toEqual(["t1"]);
  });

  test("leaves everything alone that no rule asks for", async () => {
    env.add({ id: "a", content: "Deploy Renamer", section_id: "virtual" });
    env.add({
      id: "b",
      content: "Video https://bikes.example/",
      section_id: "videos",
      description: "@denatlas",
      priority: 4,
    });
    env.add({
      id: "c",
      content: "Echo https://echo.example/",
      due: { date: "2027-01-01", is_recurring: true },
    });
    env.add({ id: "d", content: "Echo https://echo.example/" });
    env.add({ id: "e", content: "Child", section_id: null, parent_id: "d" });
    env.add({
      id: "f",
      content: "Echo https://echo.example/",
      project_id: "team",
      section_id: null,
      labels: ["denatlas"],
    });
    await env.on();
    await env.run(3);
    expect(env.items()).toEqual([]);
    expect(env.todoist.writes).toEqual([]);
    // The label works anywhere that's personal, including the Inbox.
    env.add({
      id: "g",
      content: "Echo https://echo.example/",
      project_id: "inbox",
      section_id: null,
      labels: ["denatlas"],
    });
    await env.run(2);
    expect(env.todoist.closed).toEqual(["g"]);
  });

  test("keeps passwords to itself and asks", async () => {
    env.add({
      id: "t1",
      content: "Renamer",
      description: "password: hunter22",
    });
    env.add({
      id: "t2",
      content: "Sign in https://bikes.example/oauth/authorize?code=a&state=b",
    });
    await env.on();
    await env.run();
    const { review } = await env.status();
    expect(review.map((task) => task.plan?.questions[0].code)).toEqual([
      "private",
      "private",
    ]);
    expect(env.fetched).toEqual([]);
    expect(env.items()).toEqual([]);
  });
});

describe("timing and changes", () => {
  test("waits until a task has been left alone for a while", async () => {
    await env.on("future");
    await env.run(1, 1);
    env.add({
      id: "t1",
      content: "Speech tool https://whisperweb.app/",
      updated_at: new Date().toJSON(),
    });
    await env.run(1, 30);
    env.comment("t1", "still typing");
    await env.run(1, 30);
    await env.run(1, 30);
    expect(env.items()).toEqual([]);
    await env.run(1, 30);
    expect(env.items()).toMatchObject([{ why: "still typing" }]);
  });

  test("starts over when the task is edited while it's being saved", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    let reads = 0;
    env.todoist.hook = (_, path) => {
      // The second look comes right before ticking off.
      if (path === "/tasks/t1" && ++reads === 2)
        env.comment("t1", "wait, also https://mirror.example/");
    };
    await env.run();
    expect(env.todoist.closed).toEqual([]);
    await env.run(2);
    expect(env.items().map(({ url }) => url)).toEqual(
      expect.arrayContaining([
        "https://echo.example/",
        "https://mirror.example/",
      ]),
    );
    expect(env.items()).toHaveLength(2);
    expect(env.todoist.closed).toEqual(["t1"]);
  });

  test("stops when the task is moved away in the meantime", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    let reads = 0;
    env.todoist.hook = (_, path) => {
      if (path === "/tasks/t1" && ++reads === 2)
        env.todoist.tasks.get("t1")!.section_id = "virtual";
    };
    await env.run(3);
    expect(env.todoist.closed).toEqual([]);
    expect(env.row("t1")).toMatchObject({ status: "kept", reason: "moved" });
  });

  test("turning it off stops a task that is about to be ticked off", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    let reads = 0;
    env.todoist.hook = (_, path) => {
      if (path === "/tasks/t1" && ++reads === 2)
        env.engine.disableImport(env.db, env.owner);
    };
    await env.run(3);
    expect(env.items()).toHaveLength(1);
    expect(env.todoist.closed).toEqual([]);
  });

  test("only future matches leaves what was there", async () => {
    env.add({ id: "old", content: "Echo https://echo.example/" });
    await env.on("future");
    env.add({ id: "new", content: "Speech https://whisperweb.app/" });
    await env.run(2);
    expect(env.todoist.closed).toEqual(["new"]);
    expect(env.items()).toHaveLength(1);
  });

  test("a task that was put back is left alone", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    await env.run(2);
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.run(3);
    expect(env.todoist.closed).toEqual(["t1"]);
    expect(env.row("t1")).toMatchObject({
      status: "skipped",
      reason: "reopened",
    });
  });
});

describe("when things go wrong", () => {
  test("ticking off is tried again without saving again", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    let fail = true;
    env.todoist.hook = (method) => {
      if (method === "POST" && fail && env.items().length)
        return Response.json({}, { status: 500 });
    };
    await env.run();
    expect(env.row("t1")).toMatchObject({ status: "completing" });
    const before = env.row("t1")!.saved;
    fail = false;
    env.fetched.length = 0;
    await env.run(2);
    expect(env.todoist.closed).toEqual(["t1"]);
    expect(env.row("t1")!.saved).toBe(before);
    expect(env.fetched).toEqual([]);
  });

  test("a lost answer doesn't tick off twice", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    env.todoist.hook = (_, path) => {
      if (path !== "/tasks/t1/close") return;
      env.todoist.closed.push("t1");
      env.todoist.tasks.delete("t1");
      throw new Error("timeout");
    };
    await env.run(3);
    expect(env.todoist.closed).toEqual(["t1"]);
    expect(env.row("t1")?.status).toBe("done");
  });

  test("continues after a restart that came right after saving", async () => {
    env.add({
      id: "t1",
      content: "Compare Echo with MirrorThing",
      description: "https://echo.example/ https://mirror.example/",
    });
    await env.on();
    env.todoist.hook = (_, path) => {
      if (path.endsWith("/close")) throw new Error("crash");
    };
    await env.run();
    // As if it stopped with one of the two written down.
    const [first] = JSON.parse(env.row("t1")!.saved);
    env.db.$client
      .prepare(
        "UPDATE atlasTodoistTasks SET status='importing',saved=?,retryAt=0",
      )
      .run(JSON.stringify([first]));
    env.todoist.hook = null;
    await env.run(2);
    expect(env.items()).toHaveLength(2);
    expect(
      env
        .items()
        .map(({ why }) => why)
        .sort(),
    ).toEqual(["Compared with Echo.", "Compared with MirrorThing."]);
    expect(env.todoist.closed).toEqual(["t1"]);
  });

  test("asks after a save keeps failing, and doesn't hold up others", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    env.add({ id: "t2", content: "Speech https://whisperweb.app/" });
    await env.on();
    env.db.$client.exec(
      `CREATE TRIGGER broken BEFORE INSERT ON bookmarkLinks WHEN NEW.url LIKE '%echo%' BEGIN SELECT RAISE(ABORT,'no'); END`,
    );
    await env.run(12, 600);
    expect(env.todoist.closed).toEqual(["t2"]);
    expect(env.row("t1")).toMatchObject({
      status: "review",
      reason: "save_failed",
    });
    env.db.$client.exec("DROP TRIGGER broken");
    env.engine.reviewTask(env.db, env.owner, "t1", { action: "retry" });
    await env.run();
    expect(env.todoist.closed).toEqual(["t2", "t1"]);
  });

  test("waits as long as Todoist asks when it's too busy", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    env.todoist.hook = () =>
      Response.json({}, { status: 429, headers: { "retry-after": "900" } });
    expect(await env.engine.runImport(env.db, env.owner)).toBe(900_000);
    env.todoist.hook = null;
    expect((await env.status()).error).toBe("busy");
    await env.run();
    expect(await env.status()).toMatchObject({ error: null });
    expect(env.todoist.closed).toEqual(["t1"]);
  });

  test("says when Todoist needs connecting again, or changed account", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    env.todoist.hook = () => Response.json({}, { status: 401 });
    await env.run();
    expect(await env.status()).toMatchObject({
      connection: "sign_in",
      error: "sign_in",
    });
    env.todoist.hook = null;
    env.todoist.user = "u2";
    await env.run();
    expect(await env.status()).toMatchObject({
      connection: "account",
      error: "account",
    });
    expect(env.items()).toEqual([]);
    expect(env.todoist.writes).toEqual([]);
  });

  test("a section that's gone matches nothing, not the whole project", async () => {
    await env.on();
    env.todoist.sections.shift();
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    env.add({ id: "t2", content: "Echo", section_id: null });
    await env.run(2);
    expect(env.items()).toEqual([]);
    const { config, map } = await env.status();
    expect(
      ruleProblem(config.rules[0], {
        ...env.map,
        sections: map.sections.map(({ id, name, projectId }) => ({
          id,
          name,
          project_id: projectId,
        })),
      }),
    ).toBe("section_gone");
  });

  test("two checks at once save and tick off once", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.on();
    await Promise.all([env.run(), env.run(), env.run()]);
    expect(env.items()).toHaveLength(1);
    expect(env.todoist.closed).toEqual(["t1"]);
  });
});

describe("previewing and settings", () => {
  test("a preview shows the plan and changes nothing", async () => {
    env.add({ id: "t1", content: "Speech tool https://whisperweb.app/" });
    env.add({ id: "t2", content: "Try Vague" });
    const before = env.db.$client.prepare("SELECT total_changes() n").get();
    const { tasks } = await env.engine.previewImport(env.db, env.owner);
    expect(tasks).toMatchObject([
      {
        taskId: "t1",
        ruleId: "section",
        after: "complete",
        plan: { resources: [{ title: "Whisper Web" }], questions: [] },
      },
      { taskId: "t2", plan: { questions: [{ code: "several" }] } },
    ]);
    expect(env.db.$client.prepare("SELECT total_changes() n").get()).toEqual(
      before,
    );
    expect(env.todoist.writes).toEqual([]);
  });

  test("does nothing at all until it's turned on", async () => {
    env.add({ id: "t1", content: "Echo https://echo.example/" });
    await env.run(2);
    expect(env.todoist.syncs).toEqual([]);
    // Settings alone can't turn it on.
    env.engine.saveConfig(env.db, env.owner, { ...env.config, enabled: true });
    await env.run(2);
    expect(env.items()).toEqual([]);
  });

  test("a correction is used the next time, for its owner only", async () => {
    env.engine.saveConfig(env.db, env.owner, {
      ...env.config,
      overrides: [
        {
          name: "Vague",
          url: "https://bikes.example/#features",
          title: "Vague Bikes",
          description: "A game",
          tags: ["games"],
        },
      ],
    });
    const written = { title: "Try Vague", description: "", comments: [] };
    expect(
      await env.engine.previewText(env.db, env.owner, written),
    ).toMatchObject({
      resources: [
        {
          title: "Vague Bikes",
          url: "https://bikes.example/#features",
          tags: ["games"],
          how: "pinned",
        },
      ],
    });
    expect(
      (await env.engine.previewText(env.db, env.other, written)).resources,
    ).toEqual([]);
    expect(env.engine.readState(env.db, env.other).config).toBeNull();
  });

  test("a rule decides where items go and whether the task stays", async () => {
    const [list] = env.db.$client
      .prepare(
        "INSERT INTO bookmarkLists(id,name,icon,userId,createdAt) VALUES ('list1','Tools','🔧',?,0) RETURNING id",
      )
      .all(env.owner) as { id: string }[];
    const rule: Rule = {
      ...env.config.rules[0],
      after: "keep",
      listId: list.id,
      tags: ["audio"],
    };
    env.engine.saveConfig(env.db, env.owner, { ...env.config, rules: [rule] });
    env.add({ id: "t1", content: "Speech https://whisperweb.app/" });
    await env.on();
    await env.run(3);
    expect(env.todoist.writes).toEqual([]);
    expect(env.row("t1")?.status).toBe("kept");
    expect(
      env.db.$client.prepare("SELECT listId FROM bookmarksInLists").all(),
    ).toEqual([{ listId: "list1" }]);
    expect(
      queryDatabase(env.db.$client, env.owner, { tags: ["audio"] }).records,
    ).toHaveLength(1);
  });
});

describe("repairing earlier imports", () => {
  const FINISHED = "todoist:primary";
  function earlier(taskId: string, text: string, why = "") {
    const { receiptId } = capture(env.db.$client, env.owner, {
      requestId: crypto.randomUUID(),
      text,
      why: `From Todoist, task ${taskId}.${why && `\n${why}`}`,
      source: "Bridge",
    });
    return itemId(receiptId);
  }
  function finished(taskId: string, text: string) {
    const { receiptId } = capture(env.db.$client, env.owner, {
      requestId: crypto.randomUUID(),
      externalId: taskId,
      text: `https://app.todoist.com/app/task/${taskId} ${text}`,
      source: FINISHED,
    });
    return itemId(receiptId);
  }
  function itemId(receiptId: string) {
    const { id } = env.db.$client
      .prepare("SELECT min(evidenceId) id FROM atlasEvidence WHERE receipt=?")
      .get(receiptId) as { id: number };
    const { title } = itemState(env.db.$client, env.owner, id)!;
    saveStructure(env.db.$client, env.owner, id, {
      title,
      kind: "task",
      summary: "Todoist task to try something.",
      tags: ["macos", "task"],
      facts: { status: "to evaluate" },
      status: "indexed",
    });
    return id;
  }
  const list = () => env.repair.listRepairs(env.db, env.owner);

  test("repairs in place, joins the finished to-do, and can go back", async () => {
    const id = earlier(
      "abc1",
      "Test Renamer for macOS batch renaming\nTry a few files first.\nComment — love this one",
    );
    const copy = finished(
      "abc1",
      "Test Renamer for macOS batch renaming\nTo-do ticked off in Todoist on 2026-01-02\nProject: Home",
    );
    expect(list().items).toMatchObject([
      { evidenceId: id, issues: ["no_link", "title", "copy"] },
    ]);
    const before = [id, copy].map((item) =>
      itemState(env.db.$client, env.owner, item),
    );

    const plan = await env.repair.planRepair(env.db, env.owner, id);
    expect(plan).toMatchObject({
      questions: [],
      resources: [
        {
          title: "Renamer",
          url: "https://renamer.example/app/",
          note: "love this one\nFor macOS batch renaming.",
        },
      ],
    });
    // Looking changes nothing.
    expect(itemState(env.db.$client, env.owner, id)).toEqual(before[0]);

    const { title, url, description, note, tags } = plan!.resources[0];
    const change = await env.repair.applyRepair(env.db, env.owner, {
      evidenceId: id,
      resources: [{ title, url, description, note, tags }],
    });
    expect(list().items).toEqual([]);
    const found = queryDatabase(env.db.$client, env.owner, { q: "renamer" });
    expect(found.records).toHaveLength(1);
    expect(found.records[0]).toMatchObject({
      title: "Renamer",
      url: "https://renamer.example/app/",
    });
    expect(itemState(env.db.$client, env.owner, id)?.why).toBe(
      "From Todoist, task abc1.\nlove this one\nFor macOS batch renaming.",
    );
    expect(env.todoist.writes).toEqual([]);

    expect(await env.repair.undoRepair(env.db, env.owner, change!)).toBe(
      "undone",
    );
    expect(
      [id, copy].map((item) => itemState(env.db.$client, env.owner, item)),
    ).toEqual(before);
    expect(list().items).toHaveLength(1);
  });

  test("finds search pages, broken addresses and duplicates", () => {
    capture(env.db.$client, env.owner, {
      requestId: crypto.randomUUID(),
      text: "Bikes https://bikes.example/",
      source: "Notes",
    });
    const search = earlier("s1", "https://www.google.com/search?q=renamer");
    const broken = earlier("s2", "Echo https://echo.example/");
    // Saved by an earlier version that kept the bracket.
    env.db.$client
      .prepare("UPDATE atlasEvidence SET url=url||')' WHERE evidenceId=?")
      .run(broken);
    const twice = earlier("s3", "Bikes https://bikes.example/");
    earlier("s4", "Mirror https://mirror.example/");
    expect(
      Object.fromEntries(
        list().items.map((item) => [item.evidenceId, item.issues]),
      ),
    ).toEqual({
      [search]: ["search"],
      [broken]: ["address"],
      [twice]: ["duplicate"],
    });
  });

  test("several links become several items, which undoing removes", async () => {
    const id = earlier(
      "m1",
      "Compare Echo with MirrorThing",
      "[Echo](https://echo.example/) and [MirrorThing](https://mirror.example/)",
    );
    const plan = await env.repair.planRepair(env.db, env.owner, id);
    const change = await env.repair.applyRepair(env.db, env.owner, {
      evidenceId: id,
      resources: plan!.resources.map(
        ({ title, url, description, note, tags }) => ({
          title,
          url,
          description,
          note,
          tags,
        }),
      ),
    });
    expect(
      env
        .items()
        .map(({ url }) => url)
        .sort(),
    ).toEqual(["https://echo.example/", "https://mirror.example/"]);
    await env.repair.undoRepair(env.db, env.owner, change!);
    expect(env.items()).toHaveLength(1);
    expect(env.items()[0].url).toBeNull();
  });

  test("doesn't undo over a later edit, or touch anyone else's", async () => {
    const id = earlier("e1", "Test Renamer");
    const change = await env.repair.applyRepair(env.db, env.owner, {
      evidenceId: id,
      resources: [
        {
          title: "Renamer",
          url: "https://renamer.example/app/",
          description: "",
          note: "",
          tags: [],
        },
      ],
    });
    expect(await env.repair.undoRepair(env.db, env.other, change!)).toBe(
      "gone",
    );
    changeItem(env.db.$client, env.owner, id, { why: "My own words" });
    expect(await env.repair.undoRepair(env.db, env.owner, change!)).toBe(
      "edited",
    );
    expect(await env.repair.planRepair(env.db, env.other, id)).toBeNull();
  });
});
