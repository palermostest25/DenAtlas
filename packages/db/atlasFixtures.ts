import { randomUUID } from "node:crypto";

import { capture, markMissing, saveStructure, syncCapture } from "./atlas";
import { recordSync } from "./atlasCount";
import type { Status } from "./atlasCount";
import type { Connection } from "./atlasItems";
import { itemOf } from "./atlasItems";
import { say } from "./atlasStatements";

/** A made-up homelab with a known answer to every count. */
export const SMALL: Record<Status, number> = {
  running: 5,
  stopped: 1,
  removed: 1,
  undeployed: 3,
  unknown: 2,
};
export const LARGE: Record<Status, number> = {
  running: 175,
  stopped: 15,
  removed: 10,
  undeployed: 20,
  unknown: 30,
};

const NAMES =
  "Pulseboard Netmapper Shelfkeep Lampwire Vaultpine Rackview Cronbird Tidefile Mirrorbox Hearthlog Portwarden Snapfold".split(
    " ",
  );
const KINDS: [string, string][] = [
  ["monitoring", "Self-hosted monitoring with a web UI"],
  ["networking", "Self-hosted network map for a homelab"],
  ["storage", "Self-hosted file server"],
  ["backup", "Self-hosted backup server"],
];
const HOSTS = ["agent1", "agent2"];

export interface Fixture {
  name: string;
  title: string;
  status: Status;
  url: string;
  /** The item's address id, which stays valid once it's grouped. */
  item: string;
}

export function container(
  db: Connection,
  owner: string,
  {
    repo,
    name,
    host = "agent1",
    state = "running",
    port = 8000,
  }: {
    repo?: string;
    name: string;
    host?: string;
    state?: string;
    port?: number;
  },
  now?: string,
) {
  const externalId = `containers:${host}:${name}`;
  syncCapture(
    db,
    owner,
    {
      requestId: randomUUID(),
      source: "arcane:primary",
      externalId,
      text: [
        `${name} http://10.0.0.${host.at(-1)}:${port}`,
        `Image: ${repo ? `ghcr.io/${repo}` : name}:latest`,
        `State: ${state}`,
        `Project: ${name}`,
        `Service: ${name}`,
        ...(repo ? [`Repo: ${repo}`] : []),
        `Arcane host: ${host}`,
      ].join("\n"),
    },
    [],
    now,
  );
  return externalId;
}

export function star(
  db: Connection,
  owner: string,
  id: number,
  repo: string,
  ...lines: string[]
) {
  return syncCapture(db, owner, {
    requestId: randomUUID(),
    source: "github:primary",
    externalId: `starred:${id}`,
    text: [`${repo} https://github.com/${repo}`, ...lines].join("\n"),
  });
}

/** Saves a synthetic homelab. Meant for tests and demos, never real data. */
export function seedHomelab(
  db: Connection,
  owner: string,
  counts: Record<Status, number> = SMALL,
  now = new Date(),
): Fixture[] {
  const at = (hours: number) =>
    new Date(now.getTime() - hours * 3600_000).toISOString();
  const fixtures: Fixture[] = [];
  for (const host of HOSTS)
    recordSync(db, owner, `arcane:primary/${host}`, host, { at: at(0.3) });
  let index = 0;
  for (const status of Object.keys(counts) as Status[])
    for (let i = 0; i < counts[status]; i++, index++) {
      const title =
        NAMES[index] ?? `${NAMES[index % NAMES.length]} ${index + 1}`;
      const name = title.toLowerCase().replace(" ", "-");
      const repo = `demo-lab/${name}`;
      const url = `https://github.com/${repo}`;
      const [tag, about] = KINDS[index % KINDS.length];
      star(db, owner, 9000 + index, repo, about, `self-hosted, ${tag}`);
      const evidence = db
        .prepare(
          `SELECT e.evidenceId,e.entity FROM atlasEvidence e JOIN atlasReceipts r ON r.id=e.receipt
           WHERE r.owner=? AND r.externalId=?`,
        )
        .get(owner, `starred:${9000 + index}`) as {
        evidenceId: number;
        entity: string;
      };
      saveStructure(db, owner, evidence.evidenceId, {
        kind: "tool",
        title,
        summary: `${about}.`,
        tags: ["self-hosted", tag],
      });
      // The same link again is the same project.
      if (index % 3 === 0)
        capture(
          db,
          owner,
          {
            requestId: randomUUID(),
            text: `${title} again ${url}?utm_source=demo`,
            source: "Demo import",
          },
          at(90),
        );
      if (status === "running" || status === "stopped") {
        container(db, owner, {
          repo,
          name,
          port: 8000 + index,
          state: status === "running" ? "running" : "exited",
        });
        // Two copies on two hosts are two instances of one project.
        if (status === "running" && index % 4 === 0)
          container(db, owner, {
            repo,
            name,
            host: "agent2",
            port: 8000 + index,
          });
      }
      if (status === "removed") {
        const externalId = container(db, owner, {
          repo,
          name,
          port: 8000 + index,
        });
        markMissing(db, owner, "arcane:primary", externalId, at(48));
      }
      const item = itemOf(db, owner, evidence.entity)!;
      if (status === "undeployed")
        say(
          db,
          owner,
          {
            requestId: randomUUID(),
            item,
            kind: "deploy",
            parts: [{ value: "undeployed" }],
            origin: "demo",
          },
          at(1),
        );
      fixtures.push({ name, title, status, url, item: evidence.entity });
    }

  // None of these is a homelab project, so none may change the counts.
  for (const text of [
    "How I set up my home network https://blog.example.com/home-network\nA long article",
    "Bike Dash https://bikedash.example.com\nA browser game about bikes",
    "Menubar Clock https://clock.example.com\nA macOS app for your menu bar",
    "homelab dashboards https://www.google.com/search?q=homelab+dashboards",
    "Buy more drives for the server",
  ])
    capture(db, owner, {
      requestId: randomUUID(),
      text,
      source: "Demo import",
    });
  container(db, owner, { name: "postgres", port: 5432 });
  return fixtures;
}

/**
 * Projects that each came in more than one way, to show what belongs
 * together and what doesn't. All made up, like everything else here.
 */
export function seedExamples(db: Connection, owner: string, now = new Date()) {
  const at = (hours: number) =>
    new Date(now.getTime() - hours * 3600_000).toISOString();
  const note = (hours: number, text: string, why?: string) =>
    capture(
      db,
      owner,
      { requestId: randomUUID(), text, why, source: "Demo import" },
      at(hours),
    );
  const task = (id: number, hours: number, text: string) =>
    syncCapture(
      db,
      owner,
      {
        requestId: randomUUID(),
        source: "todoist:primary",
        externalId: `task:demo${id}`,
        text: `${text}\nCompleted: ${at(hours).slice(0, 10)}`,
      },
      [],
      at(hours),
    );
  const organised = (
    repo: string,
    kind: string,
    title: string,
    summary: string,
    tags: string[],
  ) => {
    const { evidenceId } = db
      .prepare(
        `SELECT e.evidenceId FROM atlasEvidence e JOIN atlasReceipts r ON r.id=e.receipt
         WHERE r.owner=? AND r.source='github:primary' AND e.url=?`,
      )
      .get(owner, `https://github.com/${repo}`) as { evidenceId: number };
    saveStructure(db, owner, evidenceId, { kind, title, summary, tags });
  };

  star(db, owner, 8001, "demo-music/raveline", "Self-hosted music server");
  organised(
    "demo-music/raveline",
    "service",
    "Raveline",
    "Self-hosted music server with a web player for a whole DJ library.",
    ["music", "self-hosted", "media-server"],
  );
  note(300, "Raveline https://github.com/demo-music/raveline?utm_source=feed");
  task(1, 200, "Test Raveline https://github.com/demo-music/raveline");
  for (const host of HOSTS)
    container(db, owner, {
      repo: "demo-music/raveline",
      name: "raveline",
      host,
      port: 8900,
    });

  star(db, owner, 8002, "demo-voice/scribesuite", "Local transcription app");
  organised(
    "demo-voice/scribesuite",
    "tool",
    "ScribeSuite",
    "Desktop app that transcribes audio locally and labels who is speaking.",
    ["transcription", "speech-to-text", "offline"],
  );
  star(db, owner, 8003, "demo-voice/whisperpage", "Transcription in a browser");
  organised(
    "demo-voice/whisperpage",
    "tool",
    "WhisperPage",
    "Transcribes audio in the browser without uploading it.",
    ["transcription", "speech-to-text", "webapp"],
  );
  note(
    60,
    "WhisperPage demo https://whisperpage.example.com",
    "Handy when I can't install anything",
  );

  star(db, owner, 8004, "demo-booth/boothkit", "Tools for playing out");
  organised(
    "demo-booth/boothkit",
    "tool",
    "BoothKit",
    "Practice DJ software with a set recorder built in.",
    ["music", "dj"],
  );
  note(
    40,
    "Set recorder https://github.com/demo-booth/boothkit/tree/main/set_recorder",
  );
}
