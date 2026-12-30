import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { capture, queryDatabase, syncCapture } from "@karakeep/db/atlas";
import {
  container,
  LARGE,
  seedHomelab,
  SMALL,
  star,
} from "@karakeep/db/atlasFixtures";
import type { Fixture } from "@karakeep/db/atlasFixtures";
import { getInMemoryDB } from "@karakeep/db/drizzle";
import { users } from "@karakeep/db/schema";
import type { AuthedContext } from "@karakeep/trpc";

import { options } from "./atlasModels";

const QUESTION = "how many homelab related things have i not deployed";
const LIKED = "How many homelab things I liked have I not deployed?";

let tasks: { id: string; content: string; description: string }[] = [];
let todoistDown = false;

async function setup() {
  vi.resetModules();
  vi.stubEnv("DATA_DIR", mkdtempSync(join(tmpdir(), "denatlas-converse-")));
  vi.stubEnv("NEXTAUTH_URL", "https://atlas.test");
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-test-secret-test-secret");
  tasks = [];
  todoistDown = false;
  vi.doMock("./atlasTodoist", async (original) => ({
    ...(await original<typeof import("./atlasTodoist")>()),
    todoistConnected: () => true,
    openTodos: async () => {
      if (todoistDown) throw new Error("down");
      return tasks;
    },
    searchTodos: async () => [],
  }));
  const db = getInMemoryDB(true);
  const people = await db
    .insert(users)
    .values([
      {
        name: "Owner",
        email: "a@example.com",
        role: "admin",
        timezone: "Australia/Perth",
      },
      { name: "Other", email: "b@example.com", role: "user" },
    ])
    .returning();
  const contexts = people.map(
    (user) =>
      ({
        db,
        user,
        req: { ip: null },
        auth: {
          type: "apiKey",
          keyId: "app",
          scopes: ["atlas:read", "atlas:readwrite", "bookmarks:read"],
        },
      }) as unknown as AuthedContext,
  );
  const { handleAtlasRequest } = await import("./atlasApi");
  const { serveAtlasMcp } = await import("./atlasMcp");
  const { save } = await import("./atlasSetup");
  const owner = people[0].id;

  async function api(
    method: string,
    query: string,
    body?: unknown,
    ctx = contexts[0],
  ) {
    const response = await handleAtlasRequest(
      new Request(`https://atlas.test/api/atlas${query}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      }),
      ctx,
    );
    return { status: response.status, body: await response.json() };
  }
  async function mcp(name: string, args = {}, ctx = contexts[0]) {
    const response = await serveAtlasMcp(
      new Request("https://atlas.test/api/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      ctx,
      "app",
    );
    const text = await response.text();
    const { result } = JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text);
    const said = result.content[0].text;
    return result.isError ? { error: said as string } : JSON.parse(said);
  }
  /** Sets which evidence AI services and connected apps may use. */
  function scope(value: "personal" | "all") {
    save(owner, "assistant", {
      origin: "https://model.example/v1",
      detail: "fixture",
      key: "model-key",
      options: options.parse({ home: true, scope: value }),
    });
  }
  return { sqlite: db.$client, owner, contexts, api, mcp, scope };
}

let env: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  env = await setup();
});

const ask = async (question: string, extra = {}, ctx = env.contexts[0]) =>
  (await env.api("POST", "?ask", { question, ...extra }, ctx)).body;
const save = (text: string) =>
  capture(env.sqlite, env.owner, { requestId: randomUUID(), text });
const item = async (name: string) =>
  queryDatabase(env.sqlite, env.owner, { q: name, includeBookmarks: false })
    .records[0].id;
const titles = (answer: { items: { title: string }[] }) =>
  answer.items.map((row) => row.title);

/** Everything of the owner's that a question must never change. */
function snapshot() {
  return JSON.stringify(
    [
      "atlasReceipts",
      "atlasEvidence",
      "atlasRecords",
      "atlasMembers",
      "atlasProjects",
      "atlasStatements",
      "atlasMatches",
      "atlasRelations",
      "atlasChanges",
      "atlasSyncs",
    ].map((table) => env.sqlite.prepare(`SELECT * FROM ${table}`).all()),
  );
}

describe("counting", () => {
  test("answers the first question without any AI", async () => {
    seedHomelab(env.sqlite, env.owner, SMALL);
    const before = snapshot();
    const answer = await ask(QUESTION);
    expect(answer).toMatchObject({
      kind: "count",
      total: 12,
      breakdown: SMALL,
      matched: 3,
    });
    expect(answer.answer).toContain(
      "**3 homelab projects are confirmed undeployed.**",
    );
    expect(answer.answer).toContain("**2 have no verified deployment status**");
    expect(answer.answer).toMatch(/last successful inventory was \d+ minutes/);
    expect(snapshot()).toBe(before);
  });

  test("250 projects come to the same numbers whatever the page size", async () => {
    seedHomelab(env.sqlite, env.owner, LARGE);
    const answer = await ask(QUESTION);
    expect(answer).toMatchObject({ total: 250, breakdown: LARGE, matched: 20 });
    env.scope("all");
    const seen = new Set<number>();
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page = await env.mcp("count_atlas", {
        question: QUESTION,
        limit: 7,
        offset,
      });
      expect(page).toMatchObject({ matched: 20, byStatus: LARGE });
      for (const row of page.items) seen.add(row.itemId);
      offset = page.nextOffset;
    }
    expect(seen.size).toBe(20);
  });

  test("follow-ups build on the answer before them", async () => {
    const fixtures = seedHomelab(env.sqlite, env.owner, SMALL);
    const first = await ask(QUESTION);
    const which = await ask("which ones?", { prior: first.id });
    expect(which.id).toBe(first.id);
    expect(titles(which)).toEqual(titles(first));

    const monitoring = await ask("only monitoring tools", { prior: first.id });
    expect(monitoring.plan).toMatchObject({
      homelab: true,
      topic: ["monitoring"],
      statuses: ["undeployed"],
    });
    expect(monitoring.total).toBeLessThan(12);

    const undeployed = fixtures.find((one) => one.status === "undeployed")!;
    tasks = [
      { id: "1", content: `Deploy ${undeployed.title}`, description: "" },
      { id: "2", content: "Buy milk", description: "" },
    ];
    const listed = await ask("which have a task in Todoist?", {
      prior: first.id,
    });
    expect(titles(listed)).toContain(undeployed.title);
    expect(listed.partial).toBe(false);
    todoistDown = true;
    expect(
      (await ask("which have a task in Todoist?", { prior: first.id })).partial,
    ).toBe(true);

    const running = await ask("what’s already running on Arcane?", {
      prior: first.id,
    });
    expect(running).toMatchObject({ matched: 5, plan: { where: "arcane" } });
    const instances = await ask("How many containers is that?", {
      prior: running.id,
    });
    expect(instances.instances).toBeGreaterThan(5);
    expect(instances.matched).toBe(5);
  });

  test("opinions narrow the count, and undo brings it back", async () => {
    const fixtures = seedHomelab(env.sqlite, env.owner, SMALL);
    const [a, b, c] = fixtures.filter((one) => one.status === "undeployed");
    const [unknown] = fixtures.filter((one) => one.status === "unknown");
    await ask(`I love ${a.title}`);
    await ask(`${b.title} is good`);
    await ask(`${c.title} is meh`);
    await ask(`${unknown.title} is SOOO good`);
    const numbers = async (question: string) => {
      const { breakdown } = await ask(question);
      return [breakdown.undeployed, breakdown.unknown];
    };
    expect(await numbers(LIKED)).toEqual([2, 1]);
    const changed = await ask(`Actually, ${a.title} is meh now`);
    expect(changed.answer).toBe(`Saved **Meh** for ${a.title}.`);
    expect(await numbers(LIKED)).toEqual([1, 1]);
    expect(await numbers(QUESTION)).toEqual([3, 2]);
    await env.api("POST", "?mark", {
      action: "undo",
      requestId: changed.saved.requestId,
    });
    expect(await numbers(LIKED)).toEqual([2, 1]);
    expect(await numbers(QUESTION)).toEqual([3, 2]);
    expect(titles(await ask("Which one did I say was meh?"))).toEqual([
      c.title,
    ]);
  });

  test("alternatives are only called that once they are", async () => {
    star(env.sqlite, env.owner, 1, "acme/rackward", "network map", "homelab");
    star(env.sqlite, env.owner, 2, "acme/cablemap", "network map", "homelab");
    const [one, two] = [await item("rackward"), await item("cablemap")];
    const question = "What alternatives to Rackward have I saved?";
    expect((await ask(question)).guessed).toBe(true);
    await env.api("POST", "?organisation", {
      action: "relate",
      item: two,
      other: one,
      kind: "alternative to",
      on: true,
    });
    const answer = await ask(question);
    expect(answer).toMatchObject({ guessed: false, matched: 1 });
    expect(answer.items[0].item).toBe(two);
  });
});

describe("an opinion in the box", () => {
  test("goes to the item it names, with the exact words", async () => {
    star(env.sqlite, env.owner, 1, "acme/transcriptionsuite", "Transcribes");
    const words =
      "TranscriptionSuite is SOOO good for local transcription but slow on my laptop";
    const requestId = randomUUID();
    const reply = await ask(words, { requestId });
    expect(reply).toMatchObject({
      kind: "opinion",
      saved: { verdict: "love", requestId },
    });
    expect(reply.saved.parts[0]).toMatchObject({
      value: "love",
      scope: "local transcription",
      words,
    });
    // The same delivery again is one opinion.
    await ask(words, { requestId });
    const detail = (
      await env.api("GET", `?item=${await item("transcriptionsuite")}`)
    ).body;
    expect(detail.opinions.history).toHaveLength(1);

    const recall = await ask("what was that transcription app I loved?");
    expect(recall.kind).toBe("recall");
    expect(recall.records[0].words).toEqual([words]);
    expect(recall.answer).toContain(
      "https://github.com/acme/transcriptionsuite",
    );
  });

  test("asks which one when it isn't certain, and saves nothing", async () => {
    star(env.sqlite, env.owner, 1, "one/bikes", "Hardware");
    star(env.sqlite, env.owner, 2, "two/bikes", "A game");
    const reply = await ask("Bikes is great");
    expect(reply.choices).toHaveLength(2);
    expect(reply.saved).toBeUndefined();
    const pointing = await ask("That one’s amazing", {
      shown: reply.choices.map((one: { item: string }) => one.item),
    });
    expect(pointing.choices).toHaveLength(2);
    const count = env.sqlite.prepare("SELECT count(*) n FROM atlasStatements");
    expect(count.get()).toEqual({ n: 0 });
    // Tapping a choice saves the words as they were said.
    const saved = await env.api("POST", "?mark", {
      action: "rate",
      item: reply.choices[1].item,
      ...reply.draft,
    });
    expect(saved.body.opinions.current[0].words).toBe("Bikes is great");
  });

  test("places are those of the list that was shown", async () => {
    star(env.sqlite, env.owner, 1, "acme/alpha", "One");
    star(env.sqlite, env.owner, 2, "acme/beta", "Two");
    const shown = [await item("beta"), await item("alpha")];
    const reply = await ask("The second one was actually great", { shown });
    expect(reply.saved.item).toBe(shown[1]);
    const price = await ask("Love the app, hate the subscription", {
      selected: shown[0],
    });
    expect(
      price.saved.parts.map((one: { value: string; scope: string }) => [
        one.value,
        one.scope,
      ]),
    ).toEqual([
      ["love", ""],
      ["dislike", "subscription"],
    ]);
  });

  test("something that isn't saved is offered, never guessed", async () => {
    star(env.sqlite, env.owner, 1, "acme/alpha", "One");
    const reply = await ask("Zephyr is great");
    expect(reply).toMatchObject({ kind: "opinion", missing: "Zephyr" });
    expect(reply.saved).toBeUndefined();
  });

  test("a preference doesn't rate either of them", async () => {
    star(env.sqlite, env.owner, 1, "acme/alpha", "One");
    star(env.sqlite, env.owner, 2, "acme/beta", "Two");
    const reply = await ask("I prefer Alpha over Beta for DJ prep");
    expect(reply.saved).toMatchObject({ verdict: null });
    expect(reply.saved.parts[0]).toMatchObject({
      versus: "Beta",
      scope: "dj prep",
    });
    const beta = await env.api("GET", `?item=${await item("beta")}`);
    expect(beta.body.opinions.history).toEqual([]);
  });

  test("two devices can't silently overwrite each other", async () => {
    star(env.sqlite, env.owner, 1, "acme/alpha", "One");
    const id = await item("alpha");
    const rate = (value: string, expected: number) =>
      env.api("POST", "?mark", {
        action: "rate",
        requestId: randomUUID(),
        item: id,
        parts: [{ value }],
        expected,
      });
    expect((await rate("love", 0)).status).toBe(200);
    expect(await rate("meh", 0)).toMatchObject({
      status: 409,
      body: { revision: 1 },
    });
  });

  test("forgetting removes the words from search too", async () => {
    star(env.sqlite, env.owner, 1, "acme/alpha", "One");
    await ask("Alpha is great for spelunking");
    const find = async () =>
      (await env.api("GET", "?q=spelunking")).body.records.length;
    expect(await find()).toBe(1);
    await env.api("POST", "?mark", {
      action: "forget",
      item: await item("alpha"),
    });
    expect(await find()).toBe(0);
  });
});

describe("connected apps", () => {
  let fixtures: Fixture[];
  beforeEach(() => {
    fixtures = seedHomelab(env.sqlite, env.owner, SMALL);
    env.scope("all");
  });

  test("rate an item, read it back and find it in the next chat", async () => {
    const { title } = fixtures[0];
    const found = await env.mcp("search_atlas", { query: title });
    const { itemId } = found.items[0];
    const key = randomUUID();
    const rated = await env.mcp("rate_atlas_item", {
      itemId,
      key,
      reaction: "love",
      words: "this is SOOO good",
    });
    expect(rated).toMatchObject({ key, revision: 1, verdict: "love" });
    expect(
      (await env.mcp("search_atlas", { opinions: ["love"] })).items[0].opinion,
    ).toEqual({ verdict: "love", words: ["this is SOOO good"] });
    expect(
      await env.mcp("rate_atlas_item", {
        itemId,
        reaction: "meh",
        expectedRevision: 0,
      }),
    ).toMatchObject({ error: expect.stringContaining("changed since") });
    const undone = await env.mcp("rate_atlas_item", {
      itemId,
      key,
      action: "undo",
    });
    expect(undone.verdict).toBeNull();
    expect((await env.mcp("search_atlas", { query: title })).totalMatched).toBe(
      found.totalMatched,
    );
  });

  test("a read-only app can count but not rate", async () => {
    const ctx = {
      ...env.contexts[0],
      auth: {
        type: "apiKey",
        keyId: "app",
        scopes: ["atlas:read", "bookmarks:read"],
      },
    } as unknown as AuthedContext;
    expect(
      (await env.mcp("count_atlas", { question: QUESTION }, ctx)).matched,
    ).toBe(3);
    const { itemId } = (
      await env.mcp("search_atlas", { query: fixtures[0].title }, ctx)
    ).items[0];
    expect(
      await env.mcp("rate_atlas_item", { itemId, reaction: "love" }, ctx),
    ).toMatchObject({ error: expect.stringContaining("permission") });
  });

  test("an app limited to personal evidence sees none of the rest", async () => {
    env.scope("personal");
    save(`My note on ${fixtures[0].title} ${fixtures[0].url}`);
    for (const reply of [
      await env.mcp("count_atlas", { question: QUESTION }),
      await env.mcp("search_atlas", { query: fixtures[0].title }),
      await env.mcp("count_atlas", { from: "network" }),
    ])
      expect(JSON.stringify(reply)).not.toMatch(
        /agent\d|10\.0\.0|arcane|self-hosted/i,
      );
    const count = await env.mcp("count_atlas", { question: QUESTION });
    expect(count.note).toContain("aren't shared");
    expect(count.byStatus.running).toBe(0);
  });
});

test("nobody reaches another person's items", async () => {
  seedHomelab(env.sqlite, env.owner, SMALL);
  const id = await item("Pulseboard");
  const other = env.contexts[1];
  expect((await ask(QUESTION, {}, other)).total).toBe(0);
  expect((await env.api("GET", `?item=${id}`, undefined, other)).status).toBe(
    404,
  );
  expect(
    (
      await env.api(
        "POST",
        "?mark",
        {
          action: "rate",
          requestId: randomUUID(),
          item: id,
          parts: [{ value: "love" }],
        },
        other,
      )
    ).status,
  ).toBe(404);
  const { id: list } = await ask(QUESTION);
  expect(
    (await env.api("GET", `?count=${list}`, undefined, other)).status,
  ).toBe(404);
});

test("one tool, three ways in, one opinion, everywhere", async () => {
  // Newly saved, so exact matches group by themselves.
  star(env.sqlite, env.owner, 7, "acme/rave", "Self-hosted music server");
  save("Rave https://github.com/acme/rave?utm_source=x");
  const done = () =>
    syncCapture(env.sqlite, env.owner, {
      requestId: randomUUID(),
      source: "todoist:primary",
      externalId: "task:1",
      text: "Test Rave https://github.com/acme/rave\nCompleted: 2026-12-01",
    });
  done();
  const found = (await env.api("GET", "?q=rave")).body;
  expect(found.totalMatched).toBe(1);
  expect(found.records[0].sources).toHaveLength(3);
  const reply = await ask("Rave is SOOO good for parties");
  expect(reply.saved.verdict).toBe("love");
  for (let i = 0; i < 2; i++) {
    star(env.sqlite, env.owner, 7, "acme/rave", "Self-hosted music server");
    done();
  }
  env.scope("all");
  const [again] = (await env.mcp("search_atlas", { query: "music server" }))
    .items;
  expect(again.opinion).toEqual({
    verdict: "love",
    words: ["Rave is SOOO good for parties"],
  });
  const loved = await ask("how many homelab tools I loved");
  expect(loved).toMatchObject({ matched: 1, breakdown: { unknown: 1 } });
  container(env.sqlite, env.owner, { repo: "acme/rave", name: "rave" });
  const { recordSync } = await import("@karakeep/db/atlasCount");
  recordSync(env.sqlite, env.owner, "arcane:primary/agent1", "agent1");
  expect((await ask("how many homelab tools I loved")).breakdown.running).toBe(
    1,
  );
});

test("the organisation page only suggests, until something is applied", async () => {
  seedHomelab(env.sqlite, env.owner, SMALL);
  env.sqlite.exec("UPDATE atlasMembers SET held=1,projectId=NULL");
  save("Pulseboard is amazing\nhttps://pulse.example.com");
  const before = env.sqlite
    .prepare("SELECT count(*) n FROM atlasMembers WHERE projectId IS NOT NULL")
    .get();
  const { body } = await env.api("POST", "?organisation", { action: "scan" });
  expect(body.matches.length).toBeGreaterThan(0);
  expect(
    env.sqlite
      .prepare(
        "SELECT count(*) n FROM atlasMembers WHERE projectId IS NOT NULL",
      )
      .get(),
  ).toEqual(before);
  expect(body.reactions[0]).toMatchObject({ words: "Pulseboard is amazing" });
  const applied = await env.api("POST", "?organisation", {
    action: "apply",
    ids: [body.matches[0].id],
  });
  expect(applied.body.outcome.applied).toBe(1);
  expect(applied.body.changes.length).toBe(body.changes.length + 1);
  const undone = await env.api("POST", "?organisation", {
    action: "undo",
    id: applied.body.changes[0].id,
  });
  expect(undone.body.outcome.ok).toBe(true);
  expect(undone.body.separate).toHaveLength(1);
});

test("a renamed or rejected tag stays that way", async () => {
  const saved = save("Thing https://example.com/thing");
  const { saveStructure, getEvidenceById } = await import("@karakeep/db/atlas");
  const { evidenceId } = env.sqlite
    .prepare("SELECT evidenceId FROM atlasEvidence WHERE receipt=?")
    .get(saved.receiptId) as { evidenceId: number };
  const tags = () =>
    getEvidenceById(env.sqlite, env.owner, evidenceId)!.tags.sort();
  const write = () =>
    saveStructure(env.sqlite, env.owner, evidenceId, {
      title: "Thing",
      tags: ["selfhost", "github", "music"],
      status: "indexed",
    });
  write();
  const rule = (body: object) =>
    env.api("POST", "?organisation", { action: "tag", ...body });
  await rule({ tag: "selfhost", becomes: "self-hosted" });
  await rule({ tag: "github", becomes: null });
  expect(tags()).toEqual(["music", "self-hosted"]);
  write();
  expect(tags()).toEqual(["music", "self-hosted"]);
});
