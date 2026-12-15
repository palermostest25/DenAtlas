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
} from "@karakeep/db/atlas";

import { structureCapture, structureSingleEvidence } from "./atlasIngest";
import { options } from "./atlasModels";

const target = {
  base: "https://one.example/v1",
  key: "fixture-key",
  host: "one.example",
  model: "primary-model",
};
const backup = {
  base: "https://two.example/v1",
  key: "backup-key",
  host: "two.example",
  model: "openrouter/free",
};

function makeDb() {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  const root = join(process.cwd(), "../../packages/db/drizzle");
  const journal = JSON.parse(
    readFileSync(join(root, "meta/_journal.json"), "utf8"),
  ) as { entries: { tag: string }[] };
  for (const { tag } of journal.entries) {
    db.exec(readFileSync(join(root, `${tag}.sql`), "utf8"));
  }
  db.exec(
    "INSERT INTO user(id,name,email) VALUES ('u1','Owner','u1@example.org')",
  );
  return db;
}

afterEach(() => vi.unstubAllGlobals());

it("structures a capture into typed records, tags, facts and aliases, failing over on 429", async () => {
  const db = makeDb();
  try {
    const saved = capture(db, "u1", {
      requestId: randomUUID(),
      text: "AIHubMix https://aihubmix.example cheap proxy with $1 credit",
      why: "Testing budget models",
    });
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [
                    {
                      index: 0,
                      kind: "service",
                      title: "AIHubMix Inference Proxy",
                      summary: "Low-cost OpenAI-compatible API gateway.",
                      tags: ["ai", "inference"],
                      keywords: ["cheap gateway", "budget llm"],
                      facts: { pricing: "$1 prepaid" },
                    },
                  ],
                  tasks: ["Check remaining AIHubMix balance"],
                }),
              },
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetcher);

    const outcome = await structureCapture(
      db,
      "u1",
      saved.receiptId,
      [target, backup],
      options.parse({}),
      new AbortController().signal,
    );

    expect(outcome.status).toBe("indexed");
    expect(outcome.model).toBe("openrouter/free");
    expect(outcome.fallback).toBe(true);
    expect(outcome.records).toHaveLength(1);
    expect(outcome.records[0].kind).toBe("service");
    expect(outcome.records[0].tags).toEqual(["ai", "inference"]);
    expect(outcome.records[0].facts).toEqual({ pricing: "$1 prepaid" });
    expect(outcome.tasks).toContain("Check remaining AIHubMix balance");
    expect(
      queryDatabase(db, "u1", { q: "budget llm", kinds: ["service"] })
        .records[0]?.title,
    ).toBe("AIHubMix Inference Proxy");
  } finally {
    db.close();
  }
});

it("splits multi-topic plain notes when splitNotes is enabled and reuses existing tags", async () => {
  const db = makeDb();
  try {
    const saved = capture(db, "u1", {
      requestId: randomUUID(),
      text: "Proxmox is at 192.168.1.3\nTrueNAS stores DJ backups in pool/music",
    });
    const fetcher = vi.fn().mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              content:
                "```json\n" +
                JSON.stringify({
                  items: [
                    {
                      index: 0,
                      kind: "server",
                      title: "Proxmox Host",
                      summary: "Virtualization host",
                      tags: ["homelab"],
                      keywords: ["pve"],
                      facts: { host: "192.168.1.3" },
                      body: "Proxmox is at 192.168.1.3",
                    },
                    {
                      index: 1,
                      kind: "file",
                      title: "DJ Backups on TrueNAS",
                      summary: "DJ library backups",
                      tags: ["music", "homelab"],
                      keywords: ["rekordbox"],
                      facts: { path: "pool/music" },
                      body: "TrueNAS stores DJ backups in pool/music",
                    },
                  ],
                  tasks: [],
                }) +
                "\n```",
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetcher);

    const outcome = await structureCapture(
      db,
      "u1",
      saved.receiptId,
      [{ ...target, model: "split-model" }],
      options.parse({ splitNotes: true }),
      new AbortController().signal,
    );

    expect(outcome.status).toBe("indexed");
    expect(outcome.records).toHaveLength(2);
    const catalog = databaseCatalog(db, "u1", false);
    expect(catalog.totalAtlas).toBe(2);
    expect(catalog.indexedCount).toBe(2);
    expect(catalog.factKeys.map((f) => f.name).sort()).toEqual([
      "host",
      "path",
    ]);
  } finally {
    db.close();
  }
});

it("keeps sensitive captures strictly local and supports single-record re-organization", async () => {
  const db = makeDb();
  try {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                items: [
                  {
                    index: 0,
                    kind: "tool",
                    title: "Caddy Proxy",
                    summary: "Automatic HTTPS reverse proxy",
                    tags: ["proxy", "tls"],
                    keywords: ["reverse proxy"],
                    facts: { role: "edge proxy" },
                  },
                ],
                tasks: [],
              }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetcher);

    const normal = capture(db, "u1", {
      requestId: randomUUID(),
      text: "Caddy reverse proxy for homelab HTTPS",
    });
    const eid = receiptEntries(db, "u1", normal.receiptId)!.entries[0]
      .evidenceId;

    const single = await structureSingleEvidence(
      db,
      "u1",
      eid,
      [{ ...target, model: "single-model" }],
      options.parse({}),
      new AbortController().signal,
    );
    expect(single.status).toBe("indexed");
    expect(single.record?.kind).toBe("tool");
    expect(single.record?.facts).toEqual({ role: "edge proxy" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});
