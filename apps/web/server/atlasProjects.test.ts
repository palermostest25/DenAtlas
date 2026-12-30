import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";

import {
  capture,
  exportCaptures,
  getEvidenceById,
  history,
  markMissing,
  queryDatabase,
  saveStructure,
  syncCapture,
  undo,
} from "@karakeep/db/atlas";
import { exportDecisions, restoreDecision } from "@karakeep/db/atlasBackup";
import { countItems, recordSync } from "@karakeep/db/atlasCount";
import {
  container,
  LARGE,
  seedHomelab,
  SMALL,
  star,
} from "@karakeep/db/atlasFixtures";
import {
  copiesOf,
  itemOf,
  refreshAllItems,
  saveOrganisation,
} from "@karakeep/db/atlasItems";
import {
  applyMatches,
  confirmRelation,
  dressRecords,
  keepApart,
  linkItems,
  listMatches,
  recentChanges,
  relatedTo,
  scanLibrary,
  takeOut,
  undoChange,
} from "@karakeep/db/atlasProjects";
import {
  clearStatements,
  ConflictError,
  forgetStatements,
  opinionsOf,
  say,
  settleStatement,
  statementsToReview,
  undoStatements,
} from "@karakeep/db/atlasStatements";
import { decisionSchema } from "@karakeep/shared/types/atlasDecisions";

let db: Database.Database;
const root = join(process.cwd(), "../../packages/db/drizzle");
const tags = (
  JSON.parse(readFileSync(join(root, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  }
).entries.map(({ tag }) => tag);
const migrate = (tag: string) =>
  db.exec(readFileSync(join(root, `${tag}.sql`), "utf8"));

function open(until = tags.length) {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  for (const tag of tags.slice(0, until)) migrate(tag);
  for (const id of ["u1", "u2"])
    db.prepare("INSERT INTO user(id,name,email) VALUES (?,?,?)").run(
      id,
      id,
      `${id}@example.org`,
    );
}
beforeEach(() => open());

const save = (text: string, more: object = {}, at?: string) =>
  capture(db, "u1", { requestId: randomUUID(), text, ...more }, at);
const search = (q: string, more: object = {}) =>
  dressRecords(
    db,
    "u1",
    queryDatabase(db, "u1", { q, includeBookmarks: false, ...more }).records,
  );
const item = (q: string) => search(q)[0].id;
const task = (id: string, title: string, ...lines: string[]) =>
  syncCapture(db, "u1", {
    requestId: randomUUID(),
    source: "todoist:primary",
    externalId: id,
    text: [
      `https://app.todoist.com/app/task/${id} ${title}`,
      "To-do ticked off in Todoist on 2026-12-01",
      ...lines,
    ].join("\n"),
  });
const rate = (
  id: string,
  value: string | null,
  words = "",
  scope = "",
  more: object = {},
) => {
  const requestId = randomUUID();
  say(db, "u1", {
    requestId,
    item: id,
    parts: [{ value, scope }],
    words,
    origin: "test",
    ...more,
  });
  return requestId;
};

describe("grouping", () => {
  it("shows a repo, a to-do and containers on two hosts as one project", () => {
    star(db, "u1", 1, "acme/rave", "Self-hosted music visualiser");
    task("t1", "Test Rave", "github.com/acme/rave");
    container(db, "u1", { repo: "acme/rave", name: "rave" });
    container(db, "u1", { repo: "acme/rave", name: "rave", host: "agent2" });
    save("Rave https://github.com/acme/rave.git?utm_source=x", {
      why: "Saw this at a party",
    });
    const found = search("rave");
    expect(found).toHaveLength(1);
    expect(found[0].url).toMatch(/^https:\/\/github\.com\/acme\/rave/);
    expect(found[0].why).toBe("Saw this at a party");
    expect(found[0].sources!.map((s) => s.role).sort()).toEqual([
      "container",
      "container",
      "repo",
      "repo",
      "task",
    ]);
    // Importing everything again changes nothing.
    star(db, "u1", 1, "acme/rave", "Self-hosted music visualiser");
    task("t1", "Test Rave", "github.com/acme/rave");
    expect(search("rave")[0].sources).toHaveLength(5);
  });

  it("keeps the ids from before a project existed working", () => {
    star(db, "u1", 1, "acme/rave");
    const before = item("rave");
    container(db, "u1", { repo: "acme/rave", name: "rave" });
    const after = item("rave");
    expect(after).not.toBe(before);
    expect(itemOf(db, "u1", before)).toBe(after);
    expect(history(db, "u1", before)).toHaveLength(1);
    expect(history(db, "u1", after)).toHaveLength(2);
  });

  it("keeps two repositories apart, whatever they have in common", () => {
    star(db, "u1", 1, "acme/rave", "Same README");
    star(db, "u1", 2, "other/rave", "Same README");
    expect(search("rave")).toHaveLength(2);
    scanLibrary(db, "u1");
    expect(listMatches(db, "u1")).toEqual([]);
  });

  it("follows a renamed repository and not the new one at its old name", () => {
    star(db, "u1", 1, "acme/old");
    save("Notes on it https://github.com/acme/old", { source: "Notes" });
    star(db, "u1", 1, "acme/new");
    refreshAllItems(db, "u1");
    star(db, "u1", 2, "acme/old", "Something else");
    refreshAllItems(db, "u1");
    const renamed = search("new")[0];
    expect(renamed.sources!.map((s) => s.url).sort()).toEqual([
      "https://github.com/acme/new",
      "https://github.com/acme/old",
    ]);
    const taken = search("something else")[0];
    expect(taken.id).not.toBe(renamed.id);
    expect(taken.sources).toHaveLength(1);
  });

  it("keeps pages that differ in their path, question or fragment", () => {
    for (const url of [
      "https://makerworld.com/en/models/123#profileId-1",
      "https://makerworld.com/en/models/123#profileId-2",
      "https://example.com/watch?v=1",
      "https://example.com/watch?v=2",
      "https://en.wikipedia.org/wiki/Rave_(disambiguation)",
      "https://en.wikipedia.org/wiki/Rave",
    ])
      save(`Page ${url}`);
    expect(search("page")).toHaveLength(6);
  });

  it("links a folder to its repository without joining them", () => {
    star(db, "u1", 1, "acme/booth", "Booth emulator");
    save(
      "set_recorder https://github.com/acme/booth/tree/main/tools/set_recorder",
    );
    const [module] = search("set_recorder");
    expect(module.url).toContain("/tree/main/tools/set_recorder");
    expect(relatedTo(db, "u1", module.id)[0]).toMatchObject({
      kind: "module of",
      title: "acme/booth",
    });
    expect(relatedTo(db, "u1", item("booth emulator"))[0].back).toBe(true);
  });

  it("doesn't join three tools that one to-do compares", () => {
    for (const [i, name] of ["library", "sync", "boxer"].entries())
      star(db, "u1", i + 1, `dj/${name}`, "For DJs");
    task(
      "t1",
      "Compare them",
      "github.com/dj/library github.com/dj/sync github.com/dj/boxer",
    );
    expect(search("djs")).toHaveLength(3);
    expect(
      relatedTo(db, "u1", item("library")).some(
        (other) => other.kind === "mentioned in",
      ),
    ).toBe(true);
  });

  it("only guesses from a name, and leaves the owner to decide", () => {
    star(db, "u1", 1, "acme/rackward", "Homelab network map");
    save("Rackward https://rackward.example.com");
    expect(search("rackward")).toHaveLength(2);
    scanLibrary(db, "u1");
    const [match] = listMatches(db, "u1");
    expect(match).toMatchObject({ sure: false, reason: "Same name" });
    applyMatches(db, "u1", [match.id]);
    expect(search("rackward")).toHaveLength(1);
    undoChange(db, "u1", recentChanges(db, "u1")[0].id);
    expect(search("rackward")).toHaveLength(2);
    scanLibrary(db, "u1");
    expect(listMatches(db, "u1")).toEqual([]);
  });

  it("keeps a rejected pair apart after importing it again", () => {
    star(db, "u1", 1, "acme/rackward");
    const { receiptId } = save("Rackward https://rackward.example.com");
    scanLibrary(db, "u1");
    keepApart(db, "u1", listMatches(db, "u1")[0].id);
    undo(db, "u1", receiptId);
    save("Rackward https://rackward.example.com");
    scanLibrary(db, "u1");
    expect(listMatches(db, "u1")).toEqual([]);
  });

  it("takes one source out and doesn't put it back", () => {
    star(db, "u1", 1, "acme/rave");
    container(db, "u1", { repo: "acme/rave", name: "rave" });
    const wrong = search("rave")[0].sources!.find(
      (s) => s.role === "container",
    )!;
    takeOut(db, "u1", wrong.evidenceId);
    container(db, "u1", { repo: "acme/rave", name: "rave", state: "exited" });
    expect(search("rave")).toHaveLength(2);
  });

  it("undoes the first of two joins without losing the second", () => {
    save("One https://one.example.com");
    save("Two https://two.example.com");
    save("Three https://three.example.com");
    const [one, two, three] = ["one", "two", "three"].map(item);
    const first = linkItems(db, "u1", one, two)!;
    linkItems(db, "u1", one, three);
    undoChange(db, "u1", first.id);
    expect(itemOf(db, "u1", one)).toBe(itemOf(db, "u1", three));
    expect(itemOf(db, "u1", two)).toBe(two);
  });

  it("keeps edits made after a merge when it is undone", () => {
    save("One https://one.example.com");
    save("Two https://two.example.com");
    const change = linkItems(db, "u1", item("one"), item("two"))!;
    const shown = search("two")[0];
    saveStructure(db, "u1", shown.evidenceId!, {
      title: "My name for it",
      status: "edited",
    });
    expect(search("two")[0].title).toBe("My name for it");
    undoChange(db, "u1", change.id);
    expect(getEvidenceById(db, "u1", shown.evidenceId!)!.title).toBe(
      "My name for it",
    );
  });

  it("does nothing by itself once that's turned off", () => {
    saveOrganisation(db, "u1", { group: false });
    star(db, "u1", 1, "acme/rave");
    container(db, "u1", { repo: "acme/rave", name: "rave" });
    expect(search("rave")).toHaveLength(2);
  });

  it("never looks at someone else's items", () => {
    star(db, "u1", 1, "acme/rave");
    star(db, "u2", 1, "acme/rave");
    const mine = item("rave");
    expect(copiesOf(db, "u2", mine)).toEqual([]);
    expect(linkItems(db, "u2", mine, item("rave"))).toBeNull();
    expect(() =>
      say(db, "u2", {
        requestId: randomUUID(),
        item: mine,
        parts: [{ value: "love" }],
        origin: "test",
      }),
    ).toThrow();
  });
});

describe("a library from before projects", () => {
  it("stays as it is until its matches are applied, and can go back", () => {
    const at = tags.indexOf("0105_atlas_projects");
    open(at);
    const receipt = db.prepare(
      "INSERT INTO atlasReceipts VALUES (?,'u1',?,?,NULL,?,?,NULL,'[]',?)",
    );
    const evidence = db.prepare(
      "INSERT INTO atlasEvidence(owner,receipt,entity,title,url,body) VALUES ('u1',?,?,?,?,?)",
    );
    const add = (
      id: string,
      source: string,
      title: string,
      url: string,
      extra = "",
    ) => {
      const text = `${title} ${url}${extra}`;
      receipt.run(id, id, text, source, id, "2026-12-01T00:00:00.000Z");
      evidence.run(id, `entity-${id}`, title, url, text);
    };
    add(
      "starred:1",
      "github:primary",
      "acme/rave",
      "https://github.com/acme/rave",
    );
    add(
      "containers:agent1:rave",
      "arcane:primary",
      "rave",
      "http://10.0.0.1:80",
      "\nState: running\nRepo: acme/rave",
    );
    migrate(tags[at]);
    refreshAllItems(db, "u1");
    expect(search("rave")).toHaveLength(2);
    // A sync doesn't group what was there either.
    container(db, "u1", { repo: "acme/rave", name: "rave" });
    expect(search("rave")).toHaveLength(2);
    scanLibrary(db, "u1");
    const matches = listMatches(db, "u1");
    expect(matches).toMatchObject([
      { sure: true, reason: "Same GitHub repository" },
    ]);
    applyMatches(db, "u1", [matches[0].id]);
    expect(search("rave")).toHaveLength(1);

    db.exec(
      readFileSync(join(root, "../rollback/0105_atlas_projects.sql"), "utf8"),
    );
    const left = db
      .prepare(
        "SELECT count(*) n FROM atlasIndex WHERE atlasIndex MATCH 'rave'",
      )
      .get() as { n: number };
    expect(left.n).toBe(2);
    receipt.run(
      "x",
      "x",
      "New https://new.example.com",
      "Notes",
      "x",
      "2026-12-02",
    );
    evidence.run("x", "entity-x", "New", "https://new.example.com", "New");
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM atlasIndex WHERE atlasIndex MATCH 'new'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });
});

describe("what the owner thinks", () => {
  it("keeps the words through syncs, another view and an undo", () => {
    star(db, "u1", 1, "acme/scribe", "Local transcription");
    const id = item("scribe");
    rate(
      id,
      "love",
      "this is SOOO good for local transcription",
      "local transcription",
    );
    star(db, "u1", 1, "acme/scribe", "Local transcription, now faster");
    container(db, "u1", { repo: "acme/scribe", name: "scribe" });
    const found = search("SOOO good")[0];
    expect(found.verdict).toBe("love");
    expect(found.words).toEqual(["this is SOOO good for local transcription"]);
    const meh = rate(found.id, "meh", "that's meh now", "local transcription");
    expect(opinionsOf(db, "u1", id).verdict).toBeNull();
    expect(opinionsOf(db, "u1", found.id)).toMatchObject({
      verdict: "meh",
      revision: 2,
    });
    undoStatements(db, "u1", meh);
    expect(opinionsOf(db, "u1", found.id).verdict).toBe("love");
    // Its facts were never touched.
    expect(search("now faster")[0].text).toContain("now faster");
  });

  it("ignores a repeated request and refuses one based on an old view", () => {
    save("One https://one.example.com");
    const id = item("one");
    const request = {
      requestId: randomUUID(),
      item: id,
      parts: [{ value: "like" }],
      origin: "test",
      expected: 0,
    };
    say(db, "u1", request);
    say(db, "u1", request);
    expect(opinionsOf(db, "u1", id).history).toHaveLength(1);
    expect(() =>
      say(db, "u1", { ...request, requestId: randomUUID() }),
    ).toThrow(ConflictError);
    // A late repeat of something undone doesn't bring it back.
    undoStatements(db, "u1", request.requestId);
    say(db, "u1", request);
    expect(opinionsOf(db, "u1", id).verdict).toBeNull();
  });

  it("keeps mixed views apart and clears, undoes and forgets them", () => {
    save("App https://app.example.com");
    const id = item("app");
    say(db, "u1", {
      requestId: randomUUID(),
      item: id,
      parts: [
        { value: "love", scope: "app" },
        { value: "dislike", scope: "subscription" },
      ],
      words: "Love the app, hate the subscription",
      origin: "test",
    });
    expect(opinionsOf(db, "u1", id).verdict).toBe("mixed");
    const cleared = randomUUID();
    clearStatements(db, "u1", id, cleared);
    expect(opinionsOf(db, "u1", id).current).toEqual([]);
    undoStatements(db, "u1", cleared);
    expect(opinionsOf(db, "u1", id).current).toHaveLength(2);
    forgetStatements(db, "u1", id);
    expect(opinionsOf(db, "u1", id).history).toEqual([]);
    expect(search("hate the subscription")[0]?.words ?? []).toEqual([]);
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM atlasIndex WHERE atlasIndex MATCH 'hate'",
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it("goes back to the right half after a split, or asks", () => {
    save("One https://one.example.com");
    save("Two https://two.example.com");
    const [one, two] = [item("one"), item("two")];
    rate(two, "meh", "two is meh");
    const change = linkItems(db, "u1", one, two)!;
    expect(
      opinionsOf(db, "u1", one === change.project ? one : change.project)
        .verdict,
    ).toBe("meh");
    rate(change.project, "love", "both together are great", "together");
    undoChange(db, "u1", change.id);
    expect(opinionsOf(db, "u1", two).verdict).toBe("meh");
    expect(opinionsOf(db, "u1", one).verdict).toBeNull();
    const [unsure] = statementsToReview(db, "u1");
    settleStatement(db, "u1", unsure.id, one);
    expect(opinionsOf(db, "u1", one).verdict).toBe("love");
  });

  it("never moves to another item that gets a deleted one's number", () => {
    const { receiptId } = save("One https://one.example.com");
    rate(item("one"), "love", "wonderful");
    undo(db, "u1", receiptId);
    save("Two https://two.example.com");
    expect(opinionsOf(db, "u1", item("two")).current).toEqual([]);
    save("One https://one.example.com");
    expect(opinionsOf(db, "u1", item("one")).verdict).toBe("love");
  });
});

const homelab = { homelab: true } as const;

describe("counting", () => {
  it("answers the small homelab", () => {
    seedHomelab(db, "u1");
    const answer = countItems(db, "u1", {
      ...homelab,
      statuses: ["undeployed", "unknown"],
    });
    expect(answer.total).toBe(12);
    expect(answer.breakdown).toEqual(SMALL);
    expect(answer.matched).toBe(5);
    expect(
      answer.items.filter((row) => row.status === "undeployed"),
    ).toHaveLength(3);
    expect(countItems(db, "u2", homelab).total).toBe(0);
  });

  it("answers the large one, however often it's imported", () => {
    seedHomelab(db, "u1", LARGE);
    const answer = countItems(db, "u1", homelab);
    expect(answer.total).toBe(250);
    expect(answer.breakdown).toEqual(LARGE);
    const running = countItems(db, "u1", { ...homelab, statuses: ["running"] });
    expect(running.instances).toBeGreaterThan(running.matched);
  });

  it("counts by opinion, and undoing one brings the count back", () => {
    const all = seedHomelab(db, "u1");
    const undeployed = all.filter((one) => one.status === "undeployed");
    const [unknown] = all.filter((one) => one.status === "unknown");
    rate(undeployed[0].item, "love");
    rate(undeployed[1].item, "like");
    rate(undeployed[2].item, "meh");
    rate(unknown.item, "love");
    const liked = () => {
      const { breakdown } = countItems(db, "u1", {
        ...homelab,
        opinions: ["love", "like"],
      });
      return [breakdown.undeployed, breakdown.unknown];
    };
    const whole = () => countItems(db, "u1", homelab).breakdown;
    expect(liked()).toEqual([2, 1]);
    const change = rate(undeployed[0].item, "meh");
    expect(liked()).toEqual([1, 1]);
    expect(whole()).toEqual(SMALL);
    undoStatements(db, "u1", change);
    expect(liked()).toEqual([2, 1]);
    expect(whole()).toEqual(SMALL);
  });

  it("never takes a failed or old sync for something being gone", () => {
    seedHomelab(db, "u1");
    recordSync(db, "u1", "arcane:primary/agent1", "agent1", {
      problem: "unreachable",
    });
    expect(countItems(db, "u1", homelab).breakdown).toEqual(SMALL);
    const later = countItems(db, "u1", homelab, {
      now: Date.now() + 72 * 3600_000,
    });
    expect(later.breakdown).toMatchObject({ running: 0, unknown: 8 });
    expect(later.items.filter((row) => row.reason === "stale")).toHaveLength(6);
    expect(later.coverage.every((one) => one.stale)).toBe(true);
  });

  it("asks about a mark that contradicts what runs", () => {
    const [first] = seedHomelab(db, "u1");
    say(db, "u1", {
      requestId: randomUUID(),
      item: first.item,
      kind: "deploy",
      parts: [{ value: "undeployed" }],
      origin: "test",
    });
    const row = countItems(db, "u1", homelab).items.find(
      (one) => one.title === first.title,
    );
    expect(row).toMatchObject({ status: "unknown", reason: "conflict" });
  });

  it("doesn't mix up two services that had the same address", () => {
    recordSync(db, "u1", "arcane:primary/agent1", "agent1");
    star(db, "u1", 1, "acme/rave", "Self-hosted");
    star(db, "u1", 2, "acme/quiet", "Self-hosted");
    const old = container(db, "u1", { repo: "acme/rave", name: "rave" });
    markMissing(db, "u1", "arcane:primary", old);
    container(db, "u1", { repo: "acme/quiet", name: "quiet" });
    expect(countItems(db, "u1", homelab).breakdown).toMatchObject({
      running: 1,
      removed: 1,
    });
  });

  it("lets a later deployment settle an older mark", () => {
    const fixtures = seedHomelab(db, "u1");
    const one = fixtures.find((entry) => entry.status === "undeployed")!;
    container(db, "u1", { repo: `demo-lab/${one.name}`, name: one.name });
    expect(countItems(db, "u1", homelab).breakdown).toMatchObject({
      running: 6,
      undeployed: 2,
    });
  });

  it("only speaks for the service that was asked about", () => {
    seedHomelab(db, "u1");
    const arcane = countItems(db, "u1", { ...homelab, where: "arcane" });
    expect(arcane.breakdown).toMatchObject({ running: 5, undeployed: 5 });
    const proxmox = countItems(db, "u1", { ...homelab, where: "proxmox" });
    expect(proxmox.breakdown).toMatchObject({ unknown: 12, undeployed: 0 });
  });

  it("hides connected services from those who may not see them", () => {
    seedHomelab(db, "u1");
    save("Pulseboard notes https://github.com/demo-lab/pulseboard", {
      source: "Notes",
    });
    const answer = countItems(db, "u1", homelab, { share: "personal" });
    expect(answer.breakdown.running).toBe(0);
    expect(answer.coverage).toEqual([]);
    expect(JSON.stringify(answer)).not.toMatch(/10\.0\.0|agent1|arcane/);
    const [shown] = queryDatabase(db, "u1", {
      q: "pulseboard",
      share: "personal",
    }).records;
    const dressed = dressRecords(db, "u1", [shown], "personal")[0];
    expect(JSON.stringify(dressed)).not.toMatch(/10\.0\.0|arcane/);
  });

  it("counts apps, containers and stacks on the network", () => {
    seedHomelab(db, "u1");
    for (const [name, project] of [
      ["photos-db", "photos"],
      ["photos-web", "photos"],
    ])
      syncCapture(db, "u1", {
        requestId: randomUUID(),
        source: "arcane:primary",
        externalId: `containers:agent1:${name}`,
        text: `${name}\nState: running\nProject: ${project}\nArcane host: agent1`,
      });
    const apps = countItems(db, "u1", {
      from: "network",
      statuses: ["running"],
    });
    // Five projects, the database on its own and the photo stack.
    expect(apps.matched).toBe(7);
    expect(apps.instances).toBe(5 + 2 + 1 + 2);
  });

  it("needs a history to say what was deployed when", () => {
    seedHomelab(db, "u1");
    db.exec("UPDATE atlasSyncs SET firstOkAt='2026-01-01T00:00:00.000Z'");
    const since = new Date(Date.now() - 3600_000).toISOString();
    expect(countItems(db, "u1", { ...homelab, since }).matched).toBe(7);
    db.prepare("UPDATE atlasSyncs SET firstOkAt=?").run(
      new Date(Date.now() + 1000).toISOString(),
    );
    expect(countItems(db, "u1", { ...homelab, since }).matched).toBe(0);
  });

  it("notices when something is taken down or comes back", () => {
    star(db, "u1", 1, "acme/rave", "Self-hosted");
    recordSync(db, "u1", "arcane:primary/agent1", "agent1");
    const id = container(db, "u1", { repo: "acme/rave", name: "rave" });
    const status = () => countItems(db, "u1", homelab).items[0].status;
    expect(status()).toBe("running");
    markMissing(db, "u1", "arcane:primary", id);
    expect(status()).toBe("removed");
    container(db, "u1", { repo: "acme/rave", name: "rave", state: "exited" });
    expect(status()).toBe("stopped");
  });
});

describe("backup", () => {
  it("restores what was decided for another owner on a new server", () => {
    save("Rave https://github.com/acme/rave");
    save("Rave site https://rave.example.org");
    save("Rave fork https://github.com/other/rave");
    save("Beam https://beam.example.org");
    const [rave, site, fork, beam] = [
      "github.com/acme/rave",
      "rave.example.org",
      "github.com/other/rave",
      "beam.example.org",
    ].map((url) => search("").find((one) => one.url?.includes(url))!.id);
    linkItems(db, "u1", rave, site);
    linkItems(db, "u1", rave, fork);
    takeOut(
      db,
      "u1",
      search("fork")[0].sources!.find((one) => one.url?.includes("other/"))!
        .evidenceId,
    );
    rate(rave, "like", "good for parties", "parties");
    rate(rave, "love", "even better now", "parties");
    confirmRelation(db, "u1", beam, rave, "alternative to", true);
    saveOrganisation(db, "u1", { group: false });

    const lines = [...exportCaptures(db, "u1")].map((line) => JSON.parse(line));
    const decisions = [...exportDecisions(db, "u1")].map((line) =>
      decisionSchema.parse(JSON.parse(line)),
    );
    open();
    const restore = () => {
      for (const { createdAt, ...line } of lines)
        capture(db, "u2", line, createdAt);
      return decisions.map((one) => restoreDecision(db, "u2", one));
    };
    expect(restore()).not.toContain(false);
    restore();
    const back = dressRecords(
      db,
      "u2",
      queryDatabase(db, "u2", { q: "", includeBookmarks: false }).records,
    );
    expect(back).toHaveLength(3);
    const again = back.find((one) => one.sources!.length === 2)!;
    expect(again.verdict).toBe("love");
    expect(opinionsOf(db, "u2", again.id).history).toHaveLength(2);
    expect(relatedTo(db, "u2", again.id)[0]).toMatchObject({
      kind: "alternative to",
      confirmed: true,
    });
    expect(listMatches(db, "u2", ["separate"])).toHaveLength(2);
    scanLibrary(db, "u2");
    expect(listMatches(db, "u2")).toHaveLength(0);
  });
});
