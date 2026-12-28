import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";

import {
  capture,
  databaseCatalog,
  queryDatabase,
  receiptEntries,
  renameTags,
  requeueFailed,
  saveStructure,
  unindexedEvidence,
} from "@karakeep/db/atlas";

import { organiseBatch, tidy } from "./atlasLibrarian";
import { options } from "./atlasModels";

const target = {
  base: "https://one.example/v1",
  key: "fixture-key",
  host: "one.example",
  model: "librarian-model",
};

function makeDb() {
  const db = new Database(":memory:");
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
  return db;
}

function save(db: Database.Database, text: string, source = "Chrome") {
  return capture(db, "u1", { requestId: randomUUID(), text, source });
}

function reply(content: unknown) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify(content) } }],
  });
}

function counts() {
  return {
    indexed: 0,
    reused: 0,
    local: 0,
    failed: 0,
    processed: 0,
    model: null as string | null,
  };
}

afterEach(() => vi.unstubAllGlobals());

it("organises a whole batch in one request and reuses work for repeated URLs", async () => {
  const db = makeDb();
  try {
    save(db, "ripgrep https://github.com/BurntSushi/ripgrep");
    save(db, "Food Lab https://www.seriouseats.com/the-food-lab");
    const fetcher = vi.fn().mockResolvedValueOnce(
      reply({
        items: [
          { index: 0, kind: "link", title: "The Food Lab", tags: ["cooking"] },
          {
            index: 1,
            kind: "tool",
            title: "ripgrep",
            tags: ["cli", "search"],
            facts: { language: "Rust" },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const tally = counts();
    const ok = await organiseBatch(
      db,
      "u1",
      unindexedEvidence(db, "u1", 10, false),
      [target],
      options.parse({}),
      [],
      AbortSignal.timeout(5000),
      tally,
    );
    expect(ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(tally).toMatchObject({ indexed: 2, processed: 2 });
    const tool = queryDatabase(db, "u1", { kinds: ["tool"] }).records[0];
    expect(tool).toMatchObject({ title: "ripgrep", tags: ["cli", "search"] });
    expect(tool.facts).toEqual({ language: "Rust" });

    // The same URL arriving from another browser copies the structure.
    save(db, "ripgrep https://github.com/BurntSushi/ripgrep", "Firefox");
    const again = counts();
    await organiseBatch(
      db,
      "u1",
      unindexedEvidence(db, "u1", 10, false),
      [target],
      options.parse({}),
      [],
      AbortSignal.timeout(5000),
      again,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(again).toMatchObject({ reused: 1, processed: 1 });
    expect(databaseCatalog(db, "u1", false).rawCount).toBe(0);
  } finally {
    db.close();
  }
});

it("marks missing answers failed, can requeue them, and leaves the queue alone when models fail", async () => {
  const db = makeDb();
  try {
    save(db, "Docs https://docs.example");
    save(db, "Wiki https://wiki.example");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        reply({ items: [{ index: 0, kind: "link", title: "Wiki" }] }),
      );
    vi.stubGlobal("fetch", fetcher);
    const tally = counts();
    await organiseBatch(
      db,
      "u1",
      unindexedEvidence(db, "u1", 10, false),
      [target],
      options.parse({}),
      [],
      AbortSignal.timeout(5000),
      tally,
    );
    expect(tally).toMatchObject({ indexed: 1, failed: 1 });
    expect(unindexedEvidence(db, "u1", 10, false)).toHaveLength(0);
    expect(requeueFailed(db, "u1")).toBe(1);
    expect(unindexedEvidence(db, "u1", 10, false)).toHaveLength(1);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 500 })),
    );
    const down = counts();
    const ok = await organiseBatch(
      db,
      "u1",
      unindexedEvidence(db, "u1", 10, false),
      [target],
      options.parse({ fallback: false }),
      [],
      AbortSignal.timeout(5000),
      down,
    );
    expect(ok).toBe(false);
    expect(unindexedEvidence(db, "u1", 10, false)).toHaveLength(1);
  } finally {
    db.close();
  }
});

it("merges tags the model reports as duplicates and ignores unknown ones", async () => {
  const db = makeDb();
  try {
    const ids = ["https://a.example", "https://b.example"].map((url, i) => {
      const { receiptId } = save(db, `Item ${i} ${url}`);
      const entry = receiptEntries(db, "u1", receiptId)!.entries[0];
      saveStructure(db, "u1", entry.evidenceId, {
        tags: i ? ["tooling", "dev"] : ["tool"],
      });
      return entry.evidenceId;
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          reply({ merge: { tooling: "tool", ghost: "tool" } }),
        ),
    );
    const changed = await tidy(
      db,
      "u1",
      // A separate model id avoids the cooldown left by the outage test.
      [{ ...target, model: "tidy-model" }],
      options.parse({}),
      AbortSignal.timeout(5000),
    );
    expect(changed).toBe(1);
    expect(
      queryDatabase(db, "u1", { tags: ["tool"] }).records.map(
        (r) => r.evidenceId,
      ),
    ).toEqual(expect.arrayContaining(ids));
    expect(queryDatabase(db, "u1", { q: "tooling" }).records).toHaveLength(0);
    expect(renameTags(db, "u1", { dev: "dev" })).toBe(0);
  } finally {
    db.close();
  }
});

it("passes owner organisation rules to the librarian model", async () => {
  const db = makeDb();
  try {
    save(db, "Stirling PDF http://192.168.1.10:2071");
    const fetchMock = vi.fn().mockResolvedValueOnce(
      reply({
        items: [
          {
            index: 0,
            kind: "service",
            title: "Stirling-PDF",
            summary: "PDF tools on homelab",
            tags: ["pdf", "homelab"],
            keywords: ["merge pdf"],
            facts: { port: "2071" },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const tally = counts();
    await organiseBatch(
      db,
      "u1",
      unindexedEvidence(db, "u1", 10, false),
      [{ ...target, model: "rules-model" }],
      options.parse({
        organizeInstructions:
          "Group homelab services by purpose like pdf and media.",
      }),
      [],
      AbortSignal.timeout(5000),
      tally,
    );
    expect(tally.indexed).toBe(1);
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(sent.messages[0].content).toContain(
      "Group homelab services by purpose like pdf and media.",
    );
  } finally {
    db.close();
  }
});
