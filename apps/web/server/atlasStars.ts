import { setTimeout } from "node:timers/promises";
import type Database from "better-sqlite3";
import { z } from "zod";

import logger from "@karakeep/shared/logger";

import { save, settings } from "./atlasSetup";

type Connection = Pick<Database.Database, "prepare" | "exec">;

const API = "https://api.github.com";
/** GitHub asks for a second between changes. */
const PACE = 1000;
// Pages on github.com that look like a repository but aren't.
const NOT_OWNERS = new Set(
  "about apps codespaces collections contact customer-stories enterprise events explore features issues login marketplace notifications orgs organizations pricing pulls readme search security sessions settings signup site solutions sponsors stars team topics trending users".split(
    " ",
  ),
);

/** What stopped the last round, if anything. */
export type StarProblem = "token" | "permission" | "busy" | "down";
interface Job {
  running: boolean;
  problem: StarProblem | null;
}
const jobs: Map<string, Job> = ((
  globalThis as { __atlasStars?: Map<string, Job> }
).__atlasStars ??= new Map());

function job(owner: string) {
  let entry = jobs.get(owner);
  if (!entry) {
    entry = { running: false, problem: null };
    jobs.set(owner, entry);
  }
  return entry;
}

/** The repositories some text links to, as "owner/name" in lowercase. */
export function reposIn(text: string) {
  const found = new Set<string>();
  for (const [, user, name] of text.matchAll(
    /(?<![\w.-])(?:www\.)?github\.com\/([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]+)/gi,
  )) {
    const repo = name.replace(/\.+$/, "").replace(/\.git$/i, "");
    if (repo && !NOT_OWNERS.has(user.toLowerCase()))
      found.add(`${user}/${repo}`.toLowerCase());
  }
  return found;
}

/** Repositories saved here that haven't been checked for a star yet. */
export function unstarred(db: Connection, owner: string, login: string) {
  const rows = db
    .prepare(
      `SELECT r.externalId,r.source,r.raw,r.why,
         (SELECT group_concat(e.url,' ') FROM atlasEvidence e
          WHERE e.owner=r.owner AND e.receipt=r.id) urls
       FROM atlasReceipts r WHERE r.owner=? AND (
         r.raw LIKE '%github.com/%' OR r.why LIKE '%github.com/%' OR EXISTS (
           SELECT 1 FROM atlasEvidence e WHERE e.owner=r.owner AND e.receipt=r.id
             AND e.url LIKE '%://github.com/%'))`,
    )
    .all(owner) as {
    externalId: string | null;
    source: string;
    raw: string;
    why: string | null;
    urls: string | null;
  }[];
  const skip = new Set(
    (
      db.prepare("SELECT repo FROM atlasStars WHERE owner=?").all(owner) as {
        repo: string;
      }[]
    ).map(({ repo }) => repo),
  );
  const saved = new Set<string>();
  for (const row of rows) {
    // What came from the owner's stars has one, or had one they took back.
    if (row.source === "github:primary") {
      const [first] = reposIn(row.raw);
      if (first) skip.add(first);
    } else
      for (const repo of reposIn(`${row.raw} ${row.why} ${row.urls}`))
        saved.add(repo);
  }
  const mine = `${login.toLowerCase()}/`;
  return [...saved].filter((repo) => !skip.has(repo) && !repo.startsWith(mine));
}

function send(key: string, method: "GET" | "PUT", path: string) {
  return fetch(API + path, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${key}`,
      "User-Agent": "DenAtlas",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(method === "PUT" && { "Content-Length": "0" }),
    },
    signal: AbortSignal.timeout(15_000),
  });
}

function problemWith(response: Response): StarProblem | null {
  if (response.status === 401) return "token";
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.has("retry-after") ||
        response.headers.get("x-ratelimit-remaining") === "0"))
  )
    return "busy";
  if (response.status === 403) return "permission";
  return response.status >= 500 ? "down" : null;
}

/** Gives every repository saved here a star on GitHub, if that's turned on. */
export async function starSaved(db: Connection, owner: string, pace = PACE) {
  const entry = job(owner);
  const github = settings(owner).github;
  if (entry.running || !github?.star || !github.key) return;
  entry.running = true;
  entry.problem = null;
  const remember = db.prepare(
    "INSERT OR REPLACE INTO atlasStars(owner,repo,state,createdAt) VALUES (?,?,?,?)",
  );
  try {
    for (const repo of unstarred(db, owner, github.username ?? "")) {
      // Turning it off takes effect right away.
      const { key, star } = settings(owner).github ?? {};
      if (!key || !star) break;
      let state = "had";
      let response = await send(key, "GET", `/user/starred/${repo}`);
      if (response.status === 404) {
        response = await send(key, "PUT", `/user/starred/${repo}`);
        // A repository that's private, renamed away or deleted has none to give.
        state = response.status === 404 ? "gone" : "starred";
        await setTimeout(pace);
      }
      entry.problem = problemWith(response);
      if (entry.problem) break;
      if (response.ok || response.status === 404)
        remember.run(owner, repo, state, new Date().toISOString());
    }
  } catch {
    entry.problem = "down";
  } finally {
    entry.running = false;
  }
  if (entry.problem)
    logger.warn(`[github] Starring repositories stopped: ${entry.problem}`);
}

export function starStatus(db: Connection, owner: string) {
  const github = settings(owner).github;
  const { running, problem } = job(owner);
  const { given } = db
    .prepare(
      "SELECT count(*) given FROM atlasStars WHERE owner=? AND state='starred'",
    )
    .get(owner) as { given: number };
  return {
    on: !!github?.star,
    running,
    problem,
    given,
    left: unstarred(db, owner, github?.username ?? "").length,
  };
}
export type StarStatus = ReturnType<typeof starStatus>;

/**
 * Turns starring on or off. Without a new token the saved one is used.
 * Returns why it can't be turned on, if it can't.
 */
export async function setStarring(
  db: Connection,
  owner: string,
  on: boolean,
  token = "",
): Promise<StarProblem | "account" | null> {
  const github = settings(owner).github;
  if (!github) return "account";
  if (!on) {
    save(owner, "github", { ...github, star: undefined });
    return null;
  }
  const key = token.trim() || github.key;
  if (!key) return "token";
  const response = await send(key, "GET", "/user").catch(() => null);
  if (!response) return "down";
  const problem = problemWith(response);
  if (problem) return problem;
  const { login } = z
    .object({ login: z.string() })
    .parse(await response.json());
  // Stars belong on the account they are read from.
  if (github.username && github.username.toLowerCase() !== login.toLowerCase())
    return "account";
  save(owner, "github", {
    ...github,
    username: login,
    anonymous: undefined,
    key,
    star: true,
  });
  void starSaved(db, owner);
  return null;
}
