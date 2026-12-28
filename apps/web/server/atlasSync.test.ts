import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { beforeEach, expect, it } from "vitest";

import {
  capture,
  queryDatabase,
  receiptEntries,
  saveStructure,
} from "@karakeep/db/atlas";

import { saveItems } from "./atlasSync";

let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  const root = join(process.cwd(), "../../packages/db/drizzle");
  const journal = JSON.parse(
    readFileSync(join(root, "meta/_journal.json"), "utf8"),
  ) as { entries: { tag: string }[] };
  for (const { tag } of journal.entries)
    db.exec(readFileSync(join(root, `${tag}.sql`), "utf8"));
  db.exec(
    "INSERT INTO user(id,name,email) VALUES ('u1','Owner','u1@example.org')",
  );
});

const GITHUB = "github:primary";
const ARCANE = "arcane:primary";

function sync(source: string, items: Record<string, string>) {
  return saveItems(
    db,
    "u1",
    Object.entries(items).map(([externalId, text]) => ({
      source: source as never,
      externalId,
      text,
    })),
  );
}

/** What earlier versions did: a new copy for every changed text. */
let copies = 0;
function oldCopy(source: string, externalId: string, text: string, day = 1) {
  return capture(
    db,
    "u1",
    { requestId: `old-${++copies}`, source, externalId, text },
    `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`,
  ).receiptId;
}

const records = () => queryDatabase(db, "u1", { limit: 100 }).records;
const count = (table: string) =>
  (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
const search = (q: string) =>
  queryDatabase(db, "u1", { q }).records.map((record) => record.title);

it("updates an item in place when its service reports a change", async () => {
  const text = (description: string) =>
    `me/app https://github.com/me/app\n${description}`;
  expect(await sync(GITHUB, { "starred:1": text("Old words") })).toEqual({
    total: 1,
    added: 1,
    updated: 0,
  });
  const [first] = records();
  saveStructure(db, "u1", first.evidenceId!, {
    title: "App",
    kind: "tool",
    summary: "What it does",
    tags: ["dev"],
    facts: { language: "go" },
  });

  expect(await sync(GITHUB, { "starred:1": text("Old words") })).toMatchObject({
    added: 0,
    updated: 0,
  });
  expect(records()[0].status).toBe("indexed");

  expect(
    await sync(GITHUB, { "starred:1": text("Fresh words") }),
  ).toMatchObject({
    added: 0,
    updated: 1,
  });
  expect(records()).toMatchObject([
    {
      id: first.id,
      evidenceId: first.evidenceId,
      receiptId: first.receiptId,
      observations: 1,
      title: "App",
      summary: "What it does",
      tags: ["dev"],
      facts: { language: "go" },
      // Queued for the librarian, because the service said something new
      status: "raw",
    },
  ]);
  expect(records()[0].text).toContain("Fresh words");
  expect(search("fresh")).toEqual(["App"]);
  expect(search("old")).toEqual([]);
  expect(count("atlasReceipts")).toBe(1);
  expect(count("atlasIndex")).toBe(1);
});

it("doesn't ask the AI again when a service only says less", async () => {
  await sync(GITHUB, {
    "starred:1": "me/app https://github.com/me/app\nWords\nMIT",
  });
  saveStructure(db, "u1", records()[0].evidenceId!, { title: "App" });
  await sync(GITHUB, {
    "starred:1": "me/app https://github.com/me/app\nWords",
  });
  expect(records()).toMatchObject([{ status: "indexed", title: "App" }]);
  expect(records()[0].text).not.toContain("MIT");
});

it("folds the copies made by earlier syncs into one, keeping edits and notes", async () => {
  const text = "me/app https://github.com/me/app\nWords";
  oldCopy(GITHUB, "starred:1", `${text}\n2026-12-01T00:00:00Z`, 1);
  const edited = oldCopy(
    GITHUB,
    "starred:1",
    `${text}\n2026-12-02T00:00:00Z`,
    2,
  );
  const latest = oldCopy(
    GITHUB,
    "starred:1",
    `${text}\n2026-12-03T00:00:00Z`,
    3,
  );
  db.prepare("UPDATE atlasReceipts SET why='For work' WHERE id=?").run(edited);
  const evidence = (id: string) =>
    receiptEntries(db, "u1", id)!.entries[0].evidenceId;
  saveStructure(db, "u1", evidence(edited), {
    title: "My own name",
    tags: ["mine"],
    status: "edited",
  });
  saveStructure(db, "u1", evidence(latest), { title: "AI name", tags: ["ai"] });

  await sync(GITHUB, { "starred:1": text });
  expect(records()).toMatchObject([
    {
      receiptId: latest,
      title: "My own name",
      tags: ["mine"],
      status: "edited",
      why: "For work",
      createdAt: "2026-12-01T00:00:00.000Z",
      observations: 1,
    },
  ]);
  for (const table of ["atlasReceipts", "atlasEvidence", "atlasRecords"])
    expect(count(table)).toBe(1);
  expect(search("mine")).toEqual(["My own name"]);
});

it("keeps an item's record when its address changes", async () => {
  await sync(ARCANE, {
    "projects:a:1": "Files http://10.0.0.1:80\nState: running",
  });
  const [before] = records();
  saveStructure(db, "u1", before.evidenceId!, {
    title: "File server",
    status: "edited",
  });
  await sync(ARCANE, {
    "projects:a:1": "Files http://10.0.0.9:80\nState: running",
  });
  expect(records()).toMatchObject([
    {
      evidenceId: before.evidenceId,
      title: "File server",
      url: "http://10.0.0.9:80",
    },
  ]);
  await sync(ARCANE, { "projects:a:1": "Files\nState: exited" });
  expect(records()).toMatchObject([{ title: "File server", url: null }]);
});

it("handles items with several links, before the librarian has seen them", async () => {
  const item = (docs: string) =>
    `me/app https://github.com/me/app\nDocs at https://${docs}.example/`;
  await sync(GITHUB, { "starred:1": item("one") });
  await sync(GITHUB, { "starred:1": item("two") });
  expect(
    records()
      .map((record) => record.url)
      .sort(),
  ).toEqual(["https://github.com/me/app", "https://two.example/"]);
  expect(count("atlasIndex")).toBe(2);
  expect(search("two")).toHaveLength(1);
});

it("recognises a container after it's replaced", async () => {
  const text = (state: string, port: number) =>
    `postgres\nState: ${state}\nPorts: ${port}\nProject: shop\nService: db\nArcane host: Home`;
  const other = "redis\nProject: shop\nService: cache\nArcane host: Home";
  // Copies from when containers were known by their Docker id
  oldCopy(ARCANE, "containers:a:111", text("exited", 1), 1);
  oldCopy(ARCANE, "containers:a:222", text("running", 2), 2);
  oldCopy(ARCANE, "containers:a:333", other, 2);
  oldCopy(ARCANE, "containers:b:444", text("running", 3), 2);
  const now = (id: string) =>
    saveItems(db, "u1", [
      {
        source: ARCANE as never,
        externalId: "containers:a:shop-db-1",
        was: `containers:a:${id}`,
        text: text("running", 2),
      },
    ]);
  await now("222");
  const ids = () =>
    db
      .prepare("SELECT externalId FROM atlasReceipts ORDER BY externalId")
      .pluck()
      .all();
  // Another service, and one on another host, aren't touched
  const expected = [
    "containers:a:333",
    "containers:a:shop-db-1",
    "containers:b:444",
  ];
  expect(ids()).toEqual(expected);
  expect(await now("555")).toEqual({ total: 1, added: 0, updated: 0 });
  expect(ids()).toEqual(expected);
});

it("leaves an item as it was when the new text can't be saved", async () => {
  await sync(GITHUB, { "starred:1": "me/app https://github.com/me/app" });
  expect(
    await sync(GITHUB, {
      "starred:1": "me/app https://github.com/me/app\npassword: hunter2",
      "starred:2": "me/two https://github.com/me/two",
    }),
  ).toEqual({ total: 2, added: 1, updated: 0 });
  expect(count("atlasReceipts")).toBe(2);
});

it("counts and sorts every item, not only the latest", async () => {
  const items = Object.fromEntries(
    Array.from({ length: 300 }, (_, i) => [
      `starred:${i}`,
      `${String((i * 7) % 300).padStart(3, "0")} repo https://github.com/me/r${i}`,
    ]),
  );
  await sync(GITHUB, items);
  const query = (input: object) =>
    queryDatabase(db, "u1", { sources: [GITHUB], limit: 2, ...input });
  const byTitle = query({ sort: "title" });
  expect(byTitle.totalMatched).toBe(300);
  expect(byTitle.records.map((r) => r.title)).toEqual(["000 repo", "001 repo"]);
  expect(
    query({ sort: "title", offset: 298 }).records.map((r) => r.title),
  ).toEqual(["298 repo", "299 repo"]);
  expect(query({ q: "repo" }).totalMatched).toBe(300);
});

it("finds one of something when asked for several", async () => {
  await sync(GITHUB, {
    "starred:1": "a/one https://github.com/a/one\nA password manager",
    "starred:2": "b/two https://github.com/b/two\nPhoto library with a box",
  });
  for (const [query, title] of [
    ["managers", "a/one"],
    ["libraries", "b/two"],
    ["boxes", "b/two"],
    ["What do I use for photos?", "b/two"],
  ])
    expect(search(query)).toEqual([title]);
});

it("notes when a service is removed, and when it's back", async () => {
  const both = {
    "containers:h1:vault": "Vault\nState: running",
    "containers:h1:2fauth": "2FAuth\nState: running",
    "containers:h2:other": "Other\nState: running",
  };
  await sync(ARCANE, both);
  for (const { evidenceId, title } of records())
    saveStructure(db, "u1", evidenceId!, {
      title,
      facts: { status: "running", port: "10000" },
      status: "indexed",
    });
  const find = () => records().find((record) => record.title === "2FAuth")!;

  // Host h2 didn't answer, so nothing is known about what runs there.
  const { "containers:h1:vault": vault } = both;
  const left = { "containers:h1:vault": vault };
  expect(await sync(ARCANE, left)).toMatchObject({ added: 0, updated: 1 });
  expect(find()).toMatchObject({
    status: "indexed",
    facts: {
      status: expect.stringMatching(/^not found since \d{4}-\d{2}-\d{2}$/),
      port: "10000",
    },
  });
  expect(find().text).toMatch(/Not found since/);
  expect(
    records().find((record) => record.title === "Other")!.facts.status,
  ).toBe("running");
  expect(await sync(ARCANE, left)).toMatchObject({ updated: 0 });

  expect(await sync(ARCANE, both)).toMatchObject({ added: 0, updated: 1 });
  expect(find()).toMatchObject({ status: "raw", facts: { port: "10000" } });
  expect(find().facts.status).toBeUndefined();
  expect(find().text).not.toMatch(/Not found/);
});

it("gives a device a day to come back before calling it gone", async () => {
  const at = (hours: number, ids: string[]) =>
    saveItems(
      db,
      "u1",
      ids.map((id) => ({
        source: "network:primary" as never,
        externalId: `device:${id}`,
        text: `Device ${id}`,
      })),
      Date.parse("2026-12-28T00:00:00Z") + hours * 3600_000,
    );
  await at(0, ["tv", "printer"]);
  expect((await at(1, ["tv"])).updated).toBe(0);
  await at(20, ["tv", "printer"]);
  expect((await at(30, ["tv"])).updated).toBe(0);
  expect((await at(54, ["tv"])).updated).toBe(1);
  expect(search("printer")).toEqual(["Device printer"]);
  expect(
    records().find((record) => record.title === "Device printer")!.text,
  ).toContain("Not found since 2026-12-29");
});
