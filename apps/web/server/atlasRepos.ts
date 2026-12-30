import type Database from "better-sqlite3";
import { load } from "cheerio";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { z } from "zod";

import {
  imageKey,
  organisation,
  refreshItems,
  rememberRepo,
  repoChanged,
  repoOf,
} from "@karakeep/db/atlasItems";
import type { RepoMeta } from "@karakeep/db/atlasItems";
import { cleanUrl, privateHost, repoLink } from "@karakeep/db/atlasLinks";
import { fetchWithProxy } from "@karakeep/shared-server/network";
import logger from "@karakeep/shared/logger";

import { squash } from "./atlasResolve";
import { settings } from "./atlasSetup";
import type { RepoInfo } from "./atlasSetup";

type Connection = Pick<Database.Database, "prepare" | "exec">;

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
const DAY = 24 * 3600_000;
const PARALLEL = 4;
const README_SIZE = 400_000;

interface Job {
  running: boolean;
  /** When GitHub said to come back, if it asked to slow down. */
  waitUntil: number;
  problem: "busy" | "down" | null;
}
const jobs: Map<string, Job> = ((
  globalThis as { __atlasRepos?: Map<string, Job> }
).__atlasRepos ??= new Map());

function jobOf(owner: string) {
  let job = jobs.get(owner);
  if (!job) {
    job = { running: false, waitUntil: 0, problem: null };
    jobs.set(owner, job);
  }
  return job;
}

const later = (days: number) => new Date(Date.now() + days * DAY).toISOString();

/** Keeps what GitHub says about a repository, apart from what was saved. */
export function saveRepoInfo(
  db: Connection,
  owner: string,
  repoId: string,
  { name, ...info }: RepoInfo & Partial<RepoMeta>,
) {
  rememberRepo(db, owner, repoId, name);
  const known = JSON.parse(repoOf(db, owner, repoId)!.meta) as RepoMeta;
  const homepage = info.homepage && cleanUrl(info.homepage);
  const next: RepoMeta = {
    ...known,
    description: undefined,
    topics: undefined,
    license: undefined,
    archived: undefined,
    ...info,
    homepage: homepage || undefined,
  };
  if (JSON.stringify(next) === JSON.stringify(known)) return;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE atlasRepos SET meta=?,changedAt=?,
       site=CASE WHEN json_extract(meta,'$.homepage') IS ? THEN site END,
       siteCheckedAt=CASE WHEN json_extract(meta,'$.homepage') IS ? THEN siteCheckedAt END,
       checkAt=CASE WHEN json_extract(meta,'$.homepage') IS ? THEN checkAt ELSE ? END
     WHERE owner=? AND repoId=?`,
  ).run(
    JSON.stringify(next),
    now,
    next.homepage ?? null,
    next.homepage ?? null,
    next.homepage ?? null,
    now,
    owner,
    repoId,
  );
  repoChanged(db, owner, repoId);
}

const WORTH_READING =
  /feature|install|docker|deploy|platform|overview|about|what|why|getting started|quick ?start|requirement|support|highlight/i;
const PLATFORMS: [string, RegExp][] = [
  ["macOS", /\bmac ?os\b|\bos x\b/i],
  ["Windows", /\bwindows\b/i],
  ["Linux", /\blinux\b/i],
  ["iOS", /\bios\b|\biphone\b/i],
  ["Android", /\bandroid\b/i],
];
const INSTALL: [string, RegExp][] = [
  ["docker compose", /docker[- ]compose|^\s*services:\s*$/im],
  ["docker", /docker (run|pull)\b/i],
  ["homebrew", /\bbrew install\b/i],
  ["helm", /\bhelm (install|repo)\b/i],
  ["npm", /\b(npm i(nstall)? -g|npx)\b/i],
  ["pip", /\bpipx? install\b/i],
];

/**
 * The part of a README that says what something is and how it's installed.
 * It is only read as text: nothing in it is run, followed or loaded.
 */
export function readReadme(markdown: string, repo: string) {
  const name = squash(repo.split("/")[1] ?? "");
  const out: string[] = [];
  const code: string[] = [];
  let keep = true;
  let size = 0;
  const words = (node: Nodes): string =>
    node.type === "image" || node.type === "html"
      ? ""
      : "value" in node
        ? node.value
        : "children" in node
          ? node.children.map(words).join(node.type === "list" ? "\n" : "")
          : "";
  for (const node of fromMarkdown(markdown.slice(0, README_SIZE)).children) {
    if (node.type === "code") {
      code.push(node.value);
      continue;
    }
    if (node.type === "heading") {
      const title = words(node).trim();
      keep = node.depth === 1 || WORTH_READING.test(title);
      if (keep && node.depth > 1 && title && size < 2400) out.push(title);
      continue;
    }
    if (
      !keep ||
      size >= 2400 ||
      !/^(paragraph|list|blockquote)$/.test(node.type)
    )
      continue;
    const text = words(node)
      .replace(/https?:\/\/\S+/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n/g, "\n")
      .trim();
    // Badges and rows of links leave next to nothing.
    if ((text.match(/\p{L}{3,}/gu) ?? []).length < 4) continue;
    out.push(text.slice(0, 700));
    size += Math.min(700, text.length);
  }
  const shell = code.join("\n");
  const text = out.join("\n").slice(0, 2500);
  const images = new Set<string>();
  // Only an image that has the project's own name is the project.
  for (const [, image] of shell.matchAll(
    /(?:^|[\s"'])((?:[\w.-]+(?::\d+)?\/)*[\w-][\w.-]*\/[\w.-]+?)(?::[\w.-]+)?(?=["'\s]|$)/gm,
  ))
    if (!/^[./~]/.test(image) && squash(image.split("/").at(-1)!) === name)
      images.add(imageKey(image));
  return {
    text,
    images: [...images].slice(0, 6),
    install: INSTALL.filter(([, words]) => words.test(shell)).map(([n]) => n),
    platforms: PLATFORMS.filter(([, words]) => words.test(text)).map(
      ([n]) => n,
    ),
  };
}

class Slow extends Error {
  constructor(readonly until: number) {
    super("GitHub asked to slow down.");
  }
}

async function ask(url: string, headers: Record<string, string>) {
  const response = await fetch(url, {
    redirect: "manual",
    headers: { "User-Agent": "DenAtlas", ...headers },
    signal: AbortSignal.timeout(15_000),
  });
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.has("retry-after") ||
        response.headers.get("x-ratelimit-remaining") === "0"))
  ) {
    const wait = Number(response.headers.get("retry-after")) * 1000;
    const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
    throw new Slow(
      wait ? Date.now() + wait : Math.max(reset, Date.now() + 60_000),
    );
  }
  if (response.status >= 500) throw new Error("GitHub isn't responding.");
  return response;
}

function apiHeaders(owner: string, accept = "application/vnd.github+json") {
  const key = settings(owner).github?.key;
  return {
    Accept: accept,
    "X-GitHub-Api-Version": "2022-11-28",
    ...(key && { Authorization: `Bearer ${key}` }),
  };
}

const repoSchema = z.object({
  id: z.number(),
  full_name: z.string(),
  private: z.boolean(),
  description: z.string().nullish(),
  homepage: z.string().nullish(),
  topics: z.array(z.string()).nullish(),
  license: z.object({ spdx_id: z.string().nullish() }).nullish(),
  language: z.string().nullish(),
  archived: z.boolean().nullish(),
  fork: z.boolean().nullish(),
  parent: z.object({ full_name: z.string() }).nullish(),
});

/** Reads one public repository, following a rename but nowhere else. */
async function readRepo(owner: string, path: string, etag?: string | null) {
  const headers: Record<string, string> = apiHeaders(owner);
  if (etag) headers["If-None-Match"] = etag;
  let response = await ask(API + path, headers);
  const moved = response.headers.get("location");
  if (
    [301, 302, 307, 308].includes(response.status) &&
    moved &&
    /^https:\/\/api\.github\.com\/repositories\/\d+$/.test(moved)
  )
    response = await ask(moved, headers);
  if (response.status === 304) return "same" as const;
  if (!response.ok) return null;
  const repo = repoSchema.parse(await response.json());
  if (repo.private) return null;
  return { repo, etag: response.headers.get("etag") };
}

function infoOf(repo: z.infer<typeof repoSchema>) {
  const license = repo.license?.spdx_id;
  return {
    name: repo.full_name,
    description: repo.description?.trim() || undefined,
    homepage: repo.homepage?.trim() || undefined,
    topics: repo.topics?.length ? repo.topics.slice(0, 20) : undefined,
    license: license && license !== "NOASSERTION" ? license : undefined,
    language: repo.language ?? undefined,
    archived: repo.archived || undefined,
    fork: repo.fork || undefined,
    parent: repo.parent?.full_name,
  };
}

/** Finds out which repository a saved address leads to today. */
async function lookUpName(db: Connection, owner: string, name: string) {
  const found = await readRepo(owner, `/repos/${name}`);
  if (!found || found === "same") {
    db.prepare(
      `INSERT INTO atlasRepoNames(owner,name,repoId,checkAt) VALUES (?,?,NULL,?)
       ON CONFLICT(owner,name) DO UPDATE SET checkAt=excluded.checkAt`,
    ).run(owner, name, later(30));
    return;
  }
  const { repo, etag } = found;
  const id = String(repo.id);
  saveRepoInfo(db, owner, id, infoOf(repo));
  db.prepare("UPDATE atlasRepos SET etag=? WHERE owner=? AND repoId=?").run(
    etag,
    owner,
    id,
  );
  // The address may be one it had before.
  if (repo.full_name.toLowerCase() !== name) {
    rememberRepo(db, owner, id, name);
    rememberRepo(db, owner, id, repo.full_name);
  }
}

/** Whether a site itself leads back to the repository that lists it. */
async function linksBack(site: string, name: string) {
  const host = new URL(site).hostname;
  if (privateHost(host) || /(^|\.)github\.com$/.test(host)) return false;
  const response = await fetchWithProxy(site, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; DenAtlas)",
      Accept: "text/html",
    },
    size: 3_000_000,
    signal: AbortSignal.timeout(10_000) as never,
  });
  if (
    !response.ok ||
    !/text\/html|xhtml/.test(response.headers.get("content-type") ?? "")
  ) {
    (response.body as { destroy?: () => void } | null)?.destroy?.();
    return false;
  }
  const $ = load(await response.text());
  return $("a[href]")
    .toArray()
    .some((link) => {
      const href = $(link).attr("href") ?? "";
      return (
        /^https?:/i.test(href) && repoLink(href)?.repo === name.toLowerCase()
      );
    });
}

interface Due {
  repoId: string;
  name: string;
  meta: string;
  readme: string;
  readmeEtag: string | null;
  etag: string | null;
  siteCheckedAt: string | null;
  attempts: number;
}

/** Reads the README, and the rest when only GitHub's API can tell it. */
async function refreshRepo(db: Connection, owner: string, due: Due) {
  let meta = JSON.parse(due.meta) as RepoMeta;
  let { name } = due;
  // A fork's origin and a repository that's gone only show up here.
  if ((meta.fork && !meta.parent) || due.etag) {
    const found = await readRepo(
      owner,
      `/repositories/${due.repoId}`,
      due.etag,
    );
    if (found && found !== "same") {
      name = found.repo.full_name;
      saveRepoInfo(db, owner, due.repoId, infoOf(found.repo));
      db.prepare("UPDATE atlasRepos SET etag=? WHERE owner=? AND repoId=?").run(
        found.etag,
        owner,
        due.repoId,
      );
      meta = JSON.parse(repoOf(db, owner, due.repoId)!.meta) as RepoMeta;
    }
  }

  const headers: Record<string, string> = due.readmeEtag
    ? { "If-None-Match": due.readmeEtag }
    : {};
  let response = await ask(`${RAW}/${name}/HEAD/README.md`, headers);
  if (response.status === 404)
    response = await ask(`${API}/repos/${name}/readme`, {
      ...apiHeaders(owner, "application/vnd.github.raw+json"),
      ...headers,
    });
  let changed = false;
  if (response.ok) {
    const { text, images, install, platforms } = readReadme(
      await response.text(),
      name,
    );
    changed = text !== due.readme;
    meta = { ...meta, install, platforms };
    db.prepare(
      "UPDATE atlasRepos SET readme=?,images=?,meta=?,readmeEtag=? WHERE owner=? AND repoId=?",
    ).run(
      text,
      JSON.stringify(images),
      JSON.stringify(meta),
      response.headers.get("etag"),
      owner,
      due.repoId,
    );
  } else if (response.status === 404 && due.readme) {
    // It had one, so what it said may not hold anymore.
    changed = true;
    db.prepare(
      "UPDATE atlasRepos SET readme='',images='[]',readmeEtag=NULL WHERE owner=? AND repoId=?",
    ).run(owner, due.repoId);
  }

  if (meta.homepage && !due.siteCheckedAt) {
    const { claims } = db
      .prepare(
        "SELECT count(*) claims FROM atlasRepos WHERE owner=? AND json_extract(meta,'$.homepage')=?",
      )
      .get(owner, meta.homepage) as { claims: number };
    // A site several repositories list belongs to their maker, not to one.
    const verified =
      claims === 1 && (await linksBack(meta.homepage, name).catch(() => false));
    db.prepare(
      "UPDATE atlasRepos SET site=?,siteCheckedAt=? WHERE owner=? AND repoId=?",
    ).run(
      verified ? meta.homepage : null,
      new Date().toISOString(),
      owner,
      due.repoId,
    );
    changed ||= verified;
  }

  // Spread out, so they don't all come due on the same day again.
  const spread = (Number(due.repoId) % 70) / 10;
  db.prepare(
    "UPDATE atlasRepos SET state='read',attempts=0,checkAt=? WHERE owner=? AND repoId=?",
  ).run(later(14 + spread), owner, due.repoId);
  if (!changed) return;
  repoChanged(db, owner, due.repoId);
  // What the AI wrote was based on the old README. The owner's edits stay.
  if (due.readme)
    db.prepare(
      `UPDATE atlasRecords SET status='raw',updatedAt=? WHERE owner=? AND status='indexed' AND evidenceId IN (
         SELECT k.evidenceId FROM atlasKeys k JOIN atlasMembers m ON m.evidenceId=k.evidenceId
         WHERE k.owner=? AND k.key=? AND m.role='repo')`,
    ).run(new Date().toISOString(), owner, owner, `gh:${due.repoId}`);
}

/** Saved repositories that are new, or due to be read again. */
function dueRepos(db: Connection, owner: string, limit: number) {
  const now = new Date().toISOString();
  const names = db
    .prepare(
      `SELECT DISTINCT substr(k.key,6) name FROM atlasKeys k
       LEFT JOIN atlasRepoNames n ON n.owner=k.owner AND n.name=substr(k.key,6)
       WHERE k.owner=? AND k.key>='repo:' AND k.key<'repo;' AND (n.name IS NULL OR (n.repoId IS NULL AND n.checkAt<=?))
       LIMIT ?`,
    )
    .all(owner, now, limit) as { name: string }[];
  // A star that was taken back leaves nothing that needs its README.
  const repos = db
    .prepare(
      `SELECT repoId,name,meta,readme,readmeEtag,etag,siteCheckedAt,attempts FROM atlasRepos g
       WHERE owner=? AND checkAt<=? AND EXISTS (
         SELECT 1 FROM atlasKeys k WHERE k.owner=g.owner AND k.key='gh:'||g.repoId)
       ORDER BY state='new' DESC,changedAt DESC LIMIT ?`,
    )
    .all(owner, now, limit) as Due[];
  return { names: names.map(({ name }) => name), repos };
}

/**
 * Reads up on saved repositories, a few at a time. Each result is saved as it
 * comes, so stopping or a restart loses nothing.
 */
export async function enrichRepos(db: Connection, owner: string) {
  const job = jobOf(owner);
  if (
    job.running ||
    job.waitUntil > Date.now() ||
    !organisation(db, owner).enrich
  )
    return;
  job.running = true;
  job.problem = null;
  let busy = false;
  try {
    refreshItems(db, owner);
    for (;;) {
      const { names, repos } = dueRepos(db, owner, 40);
      const work: { name: string; repo?: Due }[] = [
        ...names.map((name) => ({ name })),
        ...repos.map((repo) => ({ name: repo.name, repo })),
      ];
      if (!work.length) break;
      await Promise.all(
        Array.from({ length: PARALLEL }, async () => {
          for (;;) {
            const next = work.shift();
            if (!next) return;
            // Turning it off takes effect right away.
            if (!organisation(db, owner).enrich || job.problem) return;
            try {
              if (next.repo) await refreshRepo(db, owner, next.repo);
              else await lookUpName(db, owner, next.name);
            } catch (error) {
              if (error instanceof Slow) {
                job.waitUntil = error.until;
                job.problem = "busy";
                busy = true;
                return;
              }
              if (next.repo) {
                const attempts = next.repo.attempts + 1;
                db.prepare(
                  "UPDATE atlasRepos SET attempts=?,checkAt=? WHERE owner=? AND repoId=?",
                ).run(
                  attempts,
                  later(Math.min(2 ** attempts / 24, 14)),
                  owner,
                  next.repo.repoId,
                );
              } else {
                job.problem = "down";
                return;
              }
            }
          }
        }),
      );
      refreshItems(db, owner);
      if (job.problem || !organisation(db, owner).enrich) break;
    }
  } catch (error) {
    job.problem = "down";
    logger.warn(`[github] Reading repositories stopped: ${error}`);
  } finally {
    job.running = false;
  }
  if (busy)
    // GitHub's limit is by the hour, and carrying on is all that's needed.
    setTimeout(
      () => void enrichRepos(db, owner),
      Math.min(Math.max(job.waitUntil - Date.now(), 0) + 1000, DAY),
    ).unref();
}

export function repoStatus(db: Connection, owner: string) {
  const job = jobOf(owner);
  const { total, read, due } = db
    .prepare(
      `SELECT count(*) total,coalesce(sum(state='read'),0) read,coalesce(sum(checkAt<=?),0) due FROM atlasRepos g
       WHERE owner=? AND EXISTS (SELECT 1 FROM atlasKeys k WHERE k.owner=g.owner AND k.key='gh:'||g.repoId)`,
    )
    .get(new Date().toISOString(), owner) as {
    total: number;
    read: number;
    due: number;
  };
  return {
    total,
    read,
    due,
    running: job.running,
    problem: job.problem,
    waitUntil:
      job.waitUntil > Date.now() ? new Date(job.waitUntil).toISOString() : null,
  };
}

/** Has every repository read again, changed ones only costing a glance. */
export function rereadRepos(db: Connection, owner: string) {
  db.prepare("UPDATE atlasRepos SET checkAt=? WHERE owner=?").run(
    new Date().toISOString(),
    owner,
  );
  void enrichRepos(db, owner);
}
