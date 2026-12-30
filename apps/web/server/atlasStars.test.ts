import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { capture } from "@karakeep/db/atlas";
import { getInMemoryDB } from "@karakeep/db/drizzle";
import { users } from "@karakeep/db/schema";

vi.mock("node:timers/promises", () => ({
  setTimeout: async () => undefined,
  setImmediate: async () => undefined,
}));

async function setup() {
  vi.resetModules();
  vi.stubEnv("DATA_DIR", mkdtempSync(join(tmpdir(), "denatlas-stars-")));
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-test-secret-test-secret");
  const db = getInMemoryDB(true);
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: "a@example.com" })
    .returning();
  const github = {
    login: "Me",
    stars: new Set(["liked/already"]),
    missing: new Set(["old/deleted"]),
    puts: [] as string[],
    limit: Infinity,
    allowed: true,
  };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const { pathname } = new URL(input);
    const key = new Headers(init.headers).get("authorization");
    if (key !== "Bearer good") return Response.json({}, { status: 401 });
    if (pathname === "/user") return Response.json({ login: github.login });
    const repo = pathname.replace("/user/starred/", "");
    if (init.method === "GET")
      return new Response(null, { status: github.stars.has(repo) ? 204 : 404 });
    if (!github.allowed) return Response.json({}, { status: 403 });
    if (github.puts.length >= github.limit)
      return Response.json(
        {},
        { status: 403, headers: { "retry-after": "60" } },
      );
    if (github.missing.has(repo)) return Response.json({}, { status: 404 });
    github.puts.push(repo);
    github.stars.add(repo);
    return new Response(null, { status: 204 });
  });
  const { save, settings } = await import("./atlasSetup");
  const stars = await import("./atlasStars");
  save(user.id, "github", {
    username: "me",
    anonymous: true,
    origin: "",
    detail: "",
    key: "",
  });
  const add = (text: string, source = "Notes", why?: string) =>
    capture(db.$client, user.id, {
      requestId: randomUUID(),
      text,
      source,
      why,
    });
  const turnOn = async (token = "good") => {
    const refused = await stars.setStarring(db.$client, user.id, true, token);
    await vi.waitFor(() =>
      expect(stars.starStatus(db.$client, user.id).running).toBe(false),
    );
    return refused;
  };
  return {
    owner: user.id,
    client: db.$client,
    github,
    save,
    settings,
    stars,
    add,
    turnOn,
  };
}

let env: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  env = await setup();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("finds repositories in links and words, but not GitHub's own pages", async () => {
  expect([
    ...env.stars.reposIn(
      "[Tool](https://github.com/Some/Tool.git) and github.com/a/b/tree/main#x, (https://github.com/c/d.js). https://github.com/features/actions https://notgithub.com/e/f https://gist.github.com/g/h",
    ),
  ]).toEqual(["some/tool", "a/b", "c/d.js"]);
});

test("stars what is saved once, apart from the owner's own", async () => {
  env.add("New https://github.com/some/new");
  env.add("Folder https://github.com/some/new/tree/main/docs");
  env.add("Only words", "Notes", "See github.com/other/words");
  env.add("Mine https://github.com/Me/project");
  env.add("Had https://github.com/liked/already");
  env.add("Gone https://github.com/old/deleted");
  env.add("taken/back https://github.com/taken/back", "github:primary");
  env.add("Again https://github.com/taken/back");
  expect(env.github.puts).toEqual([]);

  expect(await env.turnOn()).toBeNull();
  expect(env.github.puts.sort()).toEqual(["other/words", "some/new"]);
  expect(env.stars.starStatus(env.client, env.owner)).toMatchObject({
    on: true,
    given: 2,
    left: 0,
    problem: null,
  });

  // Taking a star back isn't undone, and only new items are looked at.
  env.github.stars.delete("some/new");
  env.add("Later https://github.com/later/on");
  await env.stars.starSaved(env.client, env.owner);
  expect(env.github.puts).toHaveLength(3);
  expect(env.github.stars.has("some/new")).toBe(false);
});

test("continues later when GitHub asks to slow down", async () => {
  for (const name of ["one", "two", "three"])
    env.add(`${name} https://github.com/some/${name}`);
  env.github.limit = 2;
  await env.turnOn();
  expect(env.stars.starStatus(env.client, env.owner)).toMatchObject({
    given: 2,
    left: 1,
    problem: "busy",
  });
  env.github.limit = Infinity;
  await env.stars.starSaved(env.client, env.owner);
  expect(env.github.puts).toHaveLength(3);
});

test("only accepts a token that works for the connected account", async () => {
  env.add("New https://github.com/some/new");
  expect(await env.turnOn("")).toBe("token");
  expect(await env.turnOn("bad")).toBe("token");
  env.github.login = "someone-else";
  expect(await env.turnOn()).toBe("account");
  expect(env.settings(env.owner).github?.star).toBeUndefined();
  env.github.login = "Me";
  env.github.allowed = false;
  await env.turnOn();
  expect(env.stars.starStatus(env.client, env.owner).problem).toBe(
    "permission",
  );
  expect(env.github.puts).toEqual([]);
});

test("saving the username again keeps the token, turning it off stops", async () => {
  await env.turnOn();
  env.save(env.owner, "github", {
    username: "me",
    anonymous: true,
    origin: "",
    detail: "",
    key: "",
  });
  expect(env.settings(env.owner).github).toMatchObject({
    star: true,
    key: "good",
  });
  await env.stars.setStarring(env.client, env.owner, false);
  env.add("New https://github.com/some/new");
  await env.stars.starSaved(env.client, env.owner);
  expect(env.github.puts).toEqual([]);
});
