import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { cleanUrl, isSearch, linkKey, repoLink } from "./atlasLinks";

export type Connection = Pick<Database.Database, "prepare" | "exec">;

/**
 * An item is what search shows once: a project the owner or a certain match
 * put together, or else every copy of one address or note. `m` and `e` are the
 * copy's rows in atlasMembers and atlasEvidence.
 */
export const ITEM = "coalesce(m.projectId,e.entity)";

/** Copies that show something is installed, rather than what it is. */
export const INSTANCE_ROLES = ["container", "guest", "app"] as const;
/** Copies that never make something a saved project by themselves. */
export const SIDE_ROLES: readonly string[] = [
  ...INSTANCE_ROLES,
  "task",
  "stack",
  "host",
  "seen",
  "ui",
  "part",
];
export const SIDE_LIST = SIDE_ROLES.map((role) => `'${role}'`).join(",");

/** Sources that only join answers and connected apps when all are shared. */
export const CONNECTED = [
  "github",
  "gitlab",
  "gitea",
  "arcane",
  "proxmox",
  "truenas",
  "network",
  "homeassistant",
  "paperless",
  "json",
  "todoist",
];
export type Share = "all" | "personal" | "manual";

/** Leaves out copies someone may not see, before anything is made of them. */
export function visibleSql(share: Share, receipt = "r") {
  if (share === "all") return "1";
  const names = CONNECTED.map((name) => `'${name}'`).join(",");
  return `substr(${receipt}.source,1,instr(${receipt}.source,':')-1) NOT IN (${names})`;
}

export const organisationDefaults = {
  /** Group new captures that are certain to be the same project. */
  group: true,
  /** Read more about saved GitHub repositories. */
  enrich: true,
};
export type Organisation = typeof organisationDefaults;

export function organisation(db: Connection, owner: string): Organisation {
  const row = db
    .prepare("SELECT config FROM atlasOrganisation WHERE owner=?")
    .get(owner) as { config: string } | undefined;
  return {
    ...organisationDefaults,
    ...(row && (JSON.parse(row.config) as Partial<Organisation>)),
  };
}

export function saveOrganisation(
  db: Connection,
  owner: string,
  change: Partial<Organisation>,
) {
  const config = { ...organisation(db, owner), ...change };
  db.prepare(
    `INSERT INTO atlasOrganisation(owner,config) VALUES (?,?)
     ON CONFLICT(owner) DO UPDATE SET config=excluded.config`,
  ).run(owner, JSON.stringify(config));
  return config;
}

export interface Copy {
  evidenceId: number;
  entity: string;
  title: string;
  url: string | null;
  body: string;
  raw: string;
  source: string;
  externalId: string | null;
  kind: string | null;
  summary: string | null;
  tags: string | null;
  status: string | null;
  projectId: string | null;
  held: number;
  role: string;
}

export interface RepoMeta {
  description?: string;
  homepage?: string;
  topics?: string[];
  license?: string;
  language?: string;
  archived?: boolean;
  fork?: boolean;
  parent?: string;
  /** Ways to install it that its README shows. */
  install?: string[];
  platforms?: string[];
  names?: string[];
}

export interface Repo {
  repoId: string;
  name: string;
  meta: string;
  readme: string;
  images: string;
  site: string | null;
}

interface Told {
  role: string;
  keys: string[];
  state: string | null;
  place: string | null;
  scope: string | null;
  stack: string | null;
  fit: number;
  fitWhy: string | null;
  category: string | null;
  about: string;
}

/** Categories by the words that give them away, the most telling first. */
const CATEGORIES: [string, RegExp][] = [
  [
    "home automation",
    /home[- ]?(assistant|automation)|zigbee|z-wave|mqtt|smart[- ]home/,
  ],
  ["backup", /back-?ups?\b|restic|borg\b|disaster recovery/],
  [
    "monitoring",
    /monitor|uptime|observab|prometheus|grafana|status[- ]page|alerting|metrics/,
  ],
  [
    "virtualisation",
    /proxmox|virtuali[sz]|hypervisor|kubernetes|\bk[38]s\b|container (manage|orchestrat)|docker[- ](ui|manage)/,
  ],
  [
    "networking",
    /network|\bdns\b|\bvpn\b|reverse[- ]proxy|wireguard|firewall|switch port|tailscale|\bproxy\b/,
  ],
  [
    "media",
    /media[- ]server|jellyfin|\bplex\b|sonarr|radarr|transcod|music server|photo (manage|librar|backup)/,
  ],
  ["storage", /storage|\bnas\b|file[- ](sync|shar|server|manag)|\bs3\b/],
  [
    "security",
    /\b2fa\b|two[- ]factor|\bsso\b|identity|password manag|authenticat/,
  ],
  ["dashboards", /dashboard|start ?page/],
  ["games", /\bgam(e|es|ing)\b/],
  ["ai", /\bai\b|\bllm|machine learning|transcri(be|ption)|speech/],
  ["music", /\bdj\b|rekordbox|\bmusic\b|audio/],
  ["development", /developer|\bapi\b|\bsdk\b|\blibrary\b|framework|\bcli\b/],
];
// Running one of these is part of looking after a homelab.
const HOMELAB_CATEGORIES = new Set([
  "home automation",
  "backup",
  "monitoring",
  "virtualisation",
  "networking",
  "media",
  "storage",
  "dashboards",
]);
const SELF_HOST = /self[- ]?host|home[- ]?lab|home[- ]?server/;
const SERVER =
  /docker[- ]compose|docker run|docker image|\bcontainer|web[- ](ui|interface|app)\b|\bserver\b|\bdaemon\b/;
const NOT_SOFTWARE =
  /awesome[- ]list|curated list|\btutorial\b|\barticle\b|blog post|3d[- ]print|cheat ?sheet/;
const DESKTOP =
  /\b(mac ?os|windows|desktop|menu ?bar|ios|android|iphone) (app|application|utility|tool|client)\b|browser extension/;

function categoryOf(tags: string, text: string) {
  for (const place of [tags, text])
    for (const [name, words] of CATEGORIES) if (words.test(place)) return name;
  return null;
}

/** Whether something can be run in a homelab: 2 yes, 1 maybe, 0 no. */
function homelabFit(copy: Copy, told: Told, text: string, tags: string) {
  const say = (fit: number, fitWhy: string) => ({ fit, fitWhy });
  if ((INSTANCE_ROLES as readonly string[]).includes(told.role))
    return say(2, "It runs, or ran, on your homelab.");
  if (SIDE_ROLES.includes(told.role) || told.role === "note")
    return say(0, "This isn't software by itself.");
  if (
    ["reference", "media", "person", "account", "task", "file"].includes(
      copy.kind ?? "",
    ) ||
    NOT_SOFTWARE.test(text) ||
    (copy.url && isSearch(new URL(copy.url)))
  )
    return say(0, "This isn't something you deploy.");
  if (SELF_HOST.test(text)) return say(2, "Described as self-hosted.");
  const homelab = HOMELAB_CATEGORIES.has(told.category ?? "");
  if (homelab && !DESKTOP.test(text))
    return SERVER.test(text)
      ? say(2, `Server software for ${told.category}.`)
      : say(1, `About ${told.category}, but maybe not something you host.`);
  if (told.category === "games" || DESKTOP.test(text))
    return say(0, "An app or game, not a service.");
  return /\bserver\b/.test(tags)
    ? say(1, "Tagged as a server.")
    : say(0, "Nothing says it's for a homelab.");
}

const line = (text: string, name: string) =>
  new RegExp(`^${name}: (.+)$`, "m").exec(text)?.[1].trim() ?? null;

/** An image's name without its version, always with where it's from. */
export function imageKey(image: string) {
  const name = image
    .toLowerCase()
    .replace(/@sha256:.*$/, "")
    .replace(/:[\w.-]+$/, "");
  const parts = name.split("/");
  if (parts.length > 1 && /[.:]|^localhost$/.test(parts[0])) return name;
  return `docker.io/${parts.length === 1 ? `library/${name}` : name}`;
}

export const GONE = /(?:^|\n)Not found since \d{4}-\d{2}-\d{2}$/;

/** What a connected service says about something it runs. */
function installed(copy: Copy) {
  const { source, externalId = "", body } = copy;
  const id = externalId ?? "";
  const gone = GONE.test(body);
  const state = (value: string | null) =>
    gone ? "removed" : /^running\b/i.test(value ?? "") ? "running" : "stopped";
  const [provider] = source.split(":");
  if (provider === "arcane") {
    const [type, agent] = id.split(":");
    const place = line(body, "Arcane host");
    const scope = `${source}/${agent}`;
    if (type === "containers") {
      const project = line(body, "Project");
      return {
        role: "container",
        state: state(line(body, "State")),
        place,
        scope,
        stack: project && `${agent}/${project}`,
      };
    }
    if (type === "projects") {
      const [name, status = ""] = body.split("\n");
      return {
        role: "stack",
        state: state(status),
        place,
        scope,
        stack: `${agent}/${name}`,
      };
    }
    return { role: "host", scope };
  }
  if (provider === "proxmox") {
    if (!/^(lxc|qemu):\d+$/.test(id))
      return { role: id.startsWith("node:") ? "host" : "ui", scope: source };
    return {
      role: "guest",
      state: state(line(body, "Status")),
      place: / on node (\S+)/.exec(body)?.[1] ?? null,
      scope: source,
    };
  }
  if (provider === "truenas") {
    if (!/^app:[^:]+$/.test(id))
      return { role: id.startsWith("app:") ? "ui" : "host", scope: source };
    const [, status, place] = /TrueNAS app \((\w+)\) on (\S+)/.exec(body) ?? [];
    return {
      role: "app",
      state: state(status),
      place: place ?? null,
      scope: source,
    };
  }
  if (provider === "network") return { role: "seen", scope: source };
  if (provider === "homeassistant") return { role: "host", scope: source };
  return null;
}

function repoByName(db: Connection, owner: string, name: string) {
  return db
    .prepare("SELECT repoId FROM atlasRepoNames WHERE owner=? AND name=?")
    .get(owner, name) as { repoId: string | null } | undefined;
}

/** gh:<id> once GitHub has told the id, which outlives a rename. */
export function repoKey(db: Connection, owner: string, name: string) {
  const id = repoByName(db, owner, name)?.repoId;
  return id ? `gh:${id}` : `repo:${name}`;
}

/** Notes a repository's id and current name, whichever source told them. */
export function rememberRepo(
  db: Connection,
  owner: string,
  repoId: string,
  name: string,
  now = new Date().toISOString(),
) {
  const known = db
    .prepare("SELECT name FROM atlasRepos WHERE owner=? AND repoId=?")
    .get(owner, repoId) as { name: string } | undefined;
  if (!known)
    db.prepare(
      `INSERT INTO atlasRepos(owner,repoId,name,checkAt,changedAt)
       VALUES (?,?,?,?,?)`,
    ).run(owner, repoId, name, now, now);
  else if (known.name.toLowerCase() !== name.toLowerCase())
    db.prepare(
      "UPDATE atlasRepos SET name=?,checkAt=?,changedAt=? WHERE owner=? AND repoId=?",
    ).run(name, now, now, owner, repoId);
  const lower = name.toLowerCase();
  const before = repoByName(db, owner, lower);
  if (before?.repoId === repoId) return;
  db.prepare(
    `INSERT INTO atlasRepoNames(owner,name,repoId,checkAt) VALUES (?,?,?,?)
     ON CONFLICT(owner,name) DO UPDATE SET repoId=excluded.repoId,checkAt=excluded.checkAt`,
  ).run(owner, lower, repoId, now);
  // Whatever only knew the name can now be matched by id.
  db.prepare(
    `UPDATE atlasMembers SET stale=1 WHERE evidenceId IN (
       SELECT evidenceId FROM atlasKeys WHERE owner=? AND key IN (?,?,?))`,
  ).run(owner, `repo:${lower}`, `in:${lower}`, `ref:repo:${lower}`);
}

/** Has every copy that belongs to a repository looked at again. */
export function repoChanged(db: Connection, owner: string, repoId: string) {
  db.prepare(
    `UPDATE atlasMembers SET stale=1 WHERE evidenceId IN (
       SELECT evidenceId FROM atlasKeys WHERE owner=? AND key=?)`,
  ).run(owner, `gh:${repoId}`);
}

export function repoOf(db: Connection, owner: string, repoId: string) {
  return db
    .prepare(
      "SELECT repoId,name,meta,readme,images,site FROM atlasRepos WHERE owner=? AND repoId=?",
    )
    .get(owner, repoId) as Repo | undefined;
}

/** Works out what one copy is, from its own text and what's known of its repo. */
function describe(db: Connection, owner: string, copy: Copy): Told {
  const told: Told = {
    role: "link",
    keys: [],
    state: null,
    place: null,
    scope: null,
    stack: null,
    fit: 0,
    fitWhy: null,
    category: null,
    about: "",
  };
  const provider = copy.source.split(":")[0];
  let repo: Repo | undefined;
  const running = copy.source.includes(":") ? installed(copy) : null;
  const link = copy.url ? repoLink(copy.url) : null;
  const first = /https?:\/\/[^\s<>"`]+/.exec(copy.raw)?.[0];
  if (running && copy.url && first && linkKey(first) !== linkKey(copy.url)) {
    // Only a link in its description, not where it runs.
    told.role = "ui";
  } else if (running) {
    Object.assign(told, running);
    const image = line(copy.body, "Image");
    const from =
      line(copy.body, "Repo") ??
      /^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/m
        .exec(copy.body)?.[0]
        .slice(19);
    if (from) told.keys.push(repoKey(db, owner, from.toLowerCase()));
    if (image && !image.includes(",")) {
      const key = imageKey(image);
      told.keys.push(`image:${key}`);
      const own = /^ghcr\.io\/([\w-]+\/[\w.-]+)$/.exec(key)?.[1];
      if (own && !from) told.keys.push(repoKey(db, owner, own));
    }
  } else if (
    provider === "github" &&
    link &&
    /^(starred|repos):\d+$/.test(copy.externalId ?? "") &&
    copy.raw.toLowerCase().startsWith(link.repo)
  ) {
    told.role = "repo";
    const repoId = copy.externalId!.split(":")[1];
    rememberRepo(db, owner, repoId, new URL(copy.url!).pathname.slice(1));
    told.keys.push(`gh:${repoId}`);
  } else if (copy.source.startsWith("todoist:")) {
    told.role = "task";
    for (const [link] of copy.body.matchAll(
      /(?<![\w@./-])(?:https?:\/\/)?(?:[a-z\d-]+\.)+[a-z]{2,}(?:\/[^\s<>"`]*)?/gi,
    )) {
      const address = /^https?:/i.test(link) ? link : `https://${link}`;
      const key = linkKey(address);
      if (!key || /^(app\.)?todoist\.com/.test(key)) continue;
      const inside = repoLink(address);
      told.keys.push(
        `ref:${inside && !inside.path ? repoKey(db, owner, inside.repo) : `link:${key}`}`,
      );
    }
  } else if (copy.url) {
    const key = linkKey(copy.url);
    if (link && !link.path) {
      told.role = "repo";
      told.keys.push(repoKey(db, owner, link.repo));
    } else if (link) {
      told.role = "part";
      told.keys.push(`in:${link.repo}`, `link:${key}`);
    } else if (key && !isSearch(new URL(cleanUrl(copy.url)!))) {
      told.role = "site";
      told.keys.push(`link:${key}`);
    }
  } else told.role = "note";

  // An address that was matched to a repository stays with it, even when
  // another repository takes over its name.
  const before = (
    db
      .prepare(
        "SELECT key FROM atlasKeys WHERE evidenceId=? AND key GLOB 'gh:*'",
      )
      .get(copy.evidenceId) as { key: string } | undefined
  )?.key;
  if (before && told.role === "repo" && copy.projectId)
    told.keys = told.keys.map((key) =>
      /^(gh|repo):/.test(key) ? before : key,
    );

  const id = told.keys.find((key) => key.startsWith("gh:"))?.slice(3);
  if (id && told.role === "repo") repo = repoOf(db, owner, id);
  if (repo) {
    if (repo.site) told.keys.push(`link:${linkKey(repo.site)}`);
    for (const image of JSON.parse(repo.images) as string[])
      told.keys.push(`image:${image}`);
    const meta = JSON.parse(repo.meta) as RepoMeta;
    told.about = [
      ...(meta.names ?? []),
      meta.description,
      meta.topics?.join(" "),
      repo.readme,
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 3000);
  }

  const tags =
    `${copy.tags ?? ""} ${repo ? (JSON.parse(repo.meta) as RepoMeta).topics?.join(" ") : ""}`
      .toLowerCase()
      .replaceAll("-", " ");
  const text = [copy.title, copy.summary, copy.body, tags, told.about]
    .join("\n")
    .toLowerCase();
  told.category = categoryOf(tags, text);
  Object.assign(told, homelabFit(copy, told, text, tags));
  told.keys = [...new Set(told.keys)];
  return told;
}

const COPY = `SELECT e.evidenceId,e.entity,coalesce(rec.title,e.title) title,e.url,e.body,
    r.raw,r.source,r.externalId,rec.kind,rec.summary,rec.tagsText tags,rec.status,
    m.projectId,m.held,m.role
  FROM atlasMembers m
  JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner`;

/** What a copy's repository says about itself, from GitHub. */
export function aboutOf(db: Connection, owner: string, evidenceId: number) {
  const row = db
    .prepare("SELECT about FROM atlasMembers WHERE evidenceId=? AND owner=?")
    .get(evidenceId, owner) as { about: string } | undefined;
  return row?.about ?? "";
}

/** Every copy that makes up an item. */
export function copiesOf(db: Connection, owner: string, item: string) {
  return db
    .prepare(
      `${COPY} WHERE m.owner=? AND (m.projectId=? OR (e.entity=? AND e.owner=? AND m.projectId IS NULL))`,
    )
    .all(owner, item, item, owner) as Copy[];
}

/** The item something belongs to now, by any id it has had. */
export function itemOf(db: Connection, owner: string, id: string) {
  const row = db
    .prepare(
      `SELECT ${ITEM} item FROM atlasEvidence e JOIN atlasMembers m ON m.evidenceId=e.evidenceId
       WHERE e.owner=? AND e.entity=? ORDER BY m.projectId IS NULL, e.evidenceId LIMIT 1`,
    )
    .get(owner, id) as { item: string } | undefined;
  if (row) return row.item;
  return db
    .prepare(
      `SELECT p.id FROM atlasProjects p WHERE p.id=? AND p.owner=?
       AND EXISTS (SELECT 1 FROM atlasMembers m WHERE m.projectId=p.id)`,
    )
    .get(id, owner)
    ? id
    : null;
}

function keysOf(db: Connection, owner: string, copies: Copy[]) {
  const read = db.prepare(
    "SELECT key FROM atlasKeys WHERE evidenceId=? AND owner=?",
  );
  return new Set(
    copies.flatMap((copy) =>
      (read.all(copy.evidenceId, owner) as { key: string }[]).map(
        ({ key }) => key,
      ),
    ),
  );
}

const repoIds = (keys: Set<string>) =>
  [...keys].filter((key) => key.startsWith("gh:"));

/** Whether the owner decided that two sets of copies aren't the same. */
export function keptApart(db: Connection, owner: string, a: Copy[], b: Copy[]) {
  const read = db.prepare(
    `SELECT 1 FROM atlasMatches WHERE owner=? AND state='separate'
     AND ((a=? AND b=?) OR (a=? AND b=?))`,
  );
  const right = [...new Set(b.map((copy) => copy.entity))];
  return [...new Set(a.map((copy) => copy.entity))].some((x) =>
    right.some((y) => read.get(owner, x, y, y, x)),
  );
}

/** Whether two items hold different repositories, so can't be one project. */
export function conflicting(
  db: Connection,
  owner: string,
  a: Copy[],
  b: Copy[],
) {
  const instance = (copy: Copy) => SIDE_ROLES.includes(copy.role);
  const left = repoIds(
    keysOf(
      db,
      owner,
      a.filter((copy) => !instance(copy)),
    ),
  );
  const right = repoIds(
    keysOf(
      db,
      owner,
      b.filter((copy) => !instance(copy)),
    ),
  );
  return (
    left.length > 0 &&
    right.length > 0 &&
    !left.some((key) => right.includes(key))
  );
}

function newProject(db: Connection, owner: string) {
  const id = `${randomUUID()}${randomUUID()}`.replaceAll("-", "");
  db.prepare(
    "INSERT INTO atlasProjects(id,owner,createdAt) VALUES (?,?,?)",
  ).run(id, owner, new Date().toISOString());
  return id;
}

export interface Move {
  entity: string;
  evidenceId: number;
  from: string | null;
}
export interface MergeDetail {
  project: string;
  /** The addresses the project was made for. */
  kept: string[];
  moved: Move[];
}

/**
 * Makes one project of several items. The first keeps its place, and the
 * change is kept so that undoing it puts every copy back where it was.
 */
export function joinItems(
  db: Connection,
  owner: string,
  [first, ...others]: string[],
  {
    reason,
    confirmed = false,
    kind = "merge",
    now = new Date().toISOString(),
  }: { reason: string; confirmed?: boolean; kind?: string; now?: string },
) {
  const kept = copiesOf(db, owner, first);
  const joining = others.flatMap((item) => copiesOf(db, owner, item));
  if (!kept.length || !joining.length) return null;
  let project = kept[0].projectId;
  const moved: Move[] = [];
  const move = db.prepare(
    "UPDATE atlasMembers SET projectId=?,reason=?,confirmed=? WHERE evidenceId=? AND owner=?",
  );
  const put = (copy: Copy, why: string | null) => {
    moved.push({
      entity: copy.entity,
      evidenceId: copy.evidenceId,
      from: copy.projectId,
    });
    move.run(project, why, Number(confirmed), copy.evidenceId, owner);
  };
  if (!project) {
    project = newProject(db, owner);
    for (const copy of kept) put(copy, null);
  }
  for (const copy of joining) put(copy, reason);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO atlasChanges(id,owner,kind,title,detail,createdAt) VALUES (?,?,?,?,?,?)`,
  ).run(
    id,
    owner,
    kind,
    `${joining[0].title.slice(0, 80)} → ${kept[0].title.slice(0, 80)}`,
    JSON.stringify({
      project,
      kept: kept.map((copy) => copy.entity),
      moved,
    } satisfies MergeDetail),
    now,
  );
  return { id, project };
}

const REASONS: [string, string][] = [
  ["gh:", "Same GitHub repository"],
  ["repo:", "Same GitHub repository"],
  ["link:", "Same address"],
  ["image:", "Same container image as its README names"],
];
export function reasonFor(key: string) {
  return REASONS.find(([start]) => key.startsWith(start))?.[1] ?? key;
}

/** Relations point at addresses, so they stay right when items are grouped. */
export function relate(
  db: Connection,
  owner: string,
  a: string,
  b: string,
  kind: string,
  why: string,
  now = new Date().toISOString(),
) {
  db.prepare(
    `INSERT INTO atlasRelations(id,owner,a,b,kind,why,seenAt) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(owner,a,b,kind) DO UPDATE SET why=excluded.why,seenAt=excluded.seenAt`,
  ).run(randomUUID(), owner, a, b, kind, why, now);
}

/** Copies that have one of these keys, other than the ones given. */
export function withKeys(
  db: Connection,
  owner: string,
  keys: string[],
  except: number,
) {
  if (!keys.length) return [];
  return db
    .prepare(
      `SELECT k.key,e.entity,m.role,m.projectId,${ITEM} item FROM atlasKeys k
       JOIN atlasMembers m ON m.evidenceId=k.evidenceId
       JOIN atlasEvidence e ON e.evidenceId=k.evidenceId
       WHERE k.owner=? AND k.key IN (${keys.map(() => "?").join(",")}) AND k.evidenceId!=?
       ORDER BY m.role!='repo', k.evidenceId LIMIT 200`,
    )
    .all(owner, ...keys, except) as {
    key: string;
    entity: string;
    role: string;
    projectId: string | null;
    item: string;
  }[];
}

function forkedFrom(db: Connection, owner: string, keys: string[]) {
  const id = keys.find((key) => key.startsWith("gh:"))?.slice(3);
  const repo = id && repoOf(db, owner, id);
  return repo ? (JSON.parse(repo.meta) as RepoMeta).parent : undefined;
}

const KIND_OF_PART: [RegExp, string, string][] = [
  [/^(tree|blob)\//, "module of", "A folder or file in that repository"],
  [/^releases?/, "related to", "A release of that repository"],
  [/^(issues|pull|discussions)/, "related to", "A discussion about it"],
];

/** Puts a copy with the project it certainly belongs to, and links the rest. */
function connect(
  db: Connection,
  owner: string,
  copy: Copy,
  { keys, role }: Told,
  auto: boolean,
) {
  const self = () => copiesOf(db, owner, copy.projectId ?? copy.entity);
  const own = new Set(keys);

  // The same address belongs together, unless it led to another repository or
  // is where another service used to be.
  const isInstance = (name: string) =>
    (INSTANCE_ROLES as readonly string[]).includes(name);
  if (!copy.projectId) {
    const [mine] = role === "repo" ? repoIds(own) : [];
    const twins = (
      db
        .prepare(
          `SELECT m.projectId,m.role,r.source,r.externalId,(SELECT key FROM atlasKeys k
             WHERE k.evidenceId=m.evidenceId AND k.key GLOB 'gh:*' AND m.role='repo') repo
           FROM atlasEvidence e JOIN atlasMembers m ON m.evidenceId=e.evidenceId
           JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
           WHERE e.owner=? AND e.entity=? AND e.evidenceId!=?
           ORDER BY m.projectId IS NULL LIMIT 50`,
        )
        .all(owner, copy.entity, copy.evidenceId) as {
        projectId: string | null;
        role: string;
        source: string;
        externalId: string | null;
        repo: string | null;
      }[]
    ).map((twin) => ({
      ...twin,
      other:
        (twin.repo && mine && twin.repo !== mine) ||
        (isInstance(role) &&
          isInstance(twin.role) &&
          (twin.externalId !== copy.externalId || twin.source !== copy.source)),
    }));
    const same = twins.find((twin) => !twin.other);
    const move = db.prepare(
      "UPDATE atlasMembers SET projectId=?,reason=? WHERE evidenceId=?",
    );
    if (same?.projectId) {
      copy.projectId = same.projectId;
      move.run(same.projectId, "Same address", copy.evidenceId);
    } else if (!same && twins.length && (isInstance(role) || !copy.held)) {
      copy.projectId = newProject(db, owner);
      move.run(
        copy.projectId,
        "Something else at the same address",
        copy.evidenceId,
      );
    }
  }

  const inside = keys.find((key) => key.startsWith("in:"))?.slice(3);
  if (inside) {
    const [parent] = withKeys(
      db,
      owner,
      [repoKey(db, owner, inside), `repo:${inside}`],
      copy.evidenceId,
    ).filter((other) => other.role === "repo");
    const path = copy.url ? (repoLink(copy.url)?.path ?? "") : "";
    const [, kind, why] = KIND_OF_PART.find(([start]) => start.test(path)) ?? [
      null,
      "related to",
      "A page of that repository",
    ];
    if (parent) relate(db, owner, copy.entity, parent.entity, kind, why);
  }

  const parent = role === "repo" && forkedFrom(db, owner, keys);
  if (parent) {
    const [original] = withKeys(
      db,
      owner,
      [repoKey(db, owner, parent.toLowerCase())],
      copy.evidenceId,
    ).filter((other) => other.role === "repo");
    if (original)
      relate(
        db,
        owner,
        copy.entity,
        original.entity,
        "fork of",
        "GitHub lists it as a fork",
      );
  }

  if (role === "task") {
    const found = withKeys(
      db,
      owner,
      keys.map((key) => key.replace(/^ref:/, "")),
      copy.evidenceId,
    ).filter((other) => ["repo", "site", "part"].includes(other.role));
    const items = new Map(found.map((other) => [other.item, other]));
    const refs = keys.filter((key) => key.startsWith("ref:"));
    if (items.size === 1 && refs.length === 1) {
      const [target] = items.keys();
      if (
        auto &&
        !copy.held &&
        !copy.projectId &&
        !keptApart(db, owner, self(), copiesOf(db, owner, target))
      )
        joinItems(db, owner, [target, copy.entity], {
          reason: "The to-do was about it",
          kind: "auto",
        });
    } else
      for (const { entity } of items.values())
        relate(db, owner, entity, copy.entity, "mentioned in", copy.title);
    return;
  }

  const strong = keys.filter((key) => !/^(in|ref):/.test(key));
  if (!strong.length || !auto || copy.held) return;
  const mine = copy.projectId ?? copy.entity;
  const seen = new Set([mine]);
  let current = mine;
  for (const other of withKeys(db, owner, strong, copy.evidenceId)) {
    if (seen.has(other.item)) continue;
    // Two copies of a database in two stacks aren't one project. What they
    // are copies of has to be saved too.
    if (isInstance(role) && isInstance(other.role)) continue;
    if (
      !isInstance(role) &&
      !isInstance(other.role) &&
      other.key.startsWith("image:")
    )
      continue;
    seen.add(other.item);
    const [here, there] = [
      copiesOf(db, owner, current),
      copiesOf(db, owner, other.item),
    ];
    if (
      conflicting(db, owner, here, there) ||
      keptApart(db, owner, here, there)
    )
      continue;
    // What was saved first keeps its place, but a repository leads.
    const order =
      isInstance(other.role) || (role === "repo" && other.role !== "repo")
        ? [current, other.item]
        : [other.item, current];
    const joined = joinItems(db, owner, order, {
      reason: reasonFor(other.key),
      kind: "auto",
    });
    if (joined) current = joined.project;
    seen.add(current);
    // A container has one origin, so the first that fits is enough.
    if (isInstance(role)) break;
  }
}

/**
 * Brings what's known about new and changed copies up to date, and groups new
 * ones that certainly belong to a project. Returns how many it did.
 */
export function refreshItems(db: Connection, owner: string, limit = 500) {
  const stale = db.prepare(
    // Sources that know a repository's id go first, so links can use it.
    `${COPY} WHERE m.owner=? AND m.stale=1
     ORDER BY r.source NOT GLOB 'github:*', e.evidenceId DESC LIMIT ?`,
  );
  if (
    !db
      .prepare("SELECT 1 FROM atlasMembers WHERE owner=? AND stale=1 LIMIT 1")
      .get(owner)
  )
    return 0;
  const { group } = organisation(db, owner);
  const write = db.prepare(
    `UPDATE atlasMembers SET stale=0,role=?,state=?,place=?,scope=?,stack=?,fit=?,fitWhy=?,category=?,about=?
     WHERE evidenceId=? AND owner=?`,
  );
  const forget = db.prepare("DELETE FROM atlasKeys WHERE evidenceId=?");
  const remember = db.prepare(
    "INSERT OR IGNORE INTO atlasKeys(evidenceId,owner,key) VALUES (?,?,?)",
  );
  let done = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const queue = stale.all(owner, limit) as Copy[];
    const told = queue.map((copy) => {
      const all = describe(db, owner, copy);
      write.run(
        all.role,
        all.state,
        all.place,
        all.scope,
        all.stack,
        all.fit,
        all.fitWhy,
        all.category,
        all.about,
        copy.evidenceId,
        owner,
      );
      forget.run(copy.evidenceId);
      for (const key of all.keys) remember.run(copy.evidenceId, owner, key);
      done++;
      return { copy, all };
    });
    const place = db.prepare(
      "SELECT projectId FROM atlasMembers WHERE evidenceId=?",
    );
    for (const { copy, all } of told) {
      // An earlier one in this round may have taken it along.
      const row = place.get(copy.evidenceId) as { projectId: string | null };
      connect(
        db,
        owner,
        { ...copy, role: all.role, projectId: row.projectId },
        all,
        group,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return done;
}

/** refreshItems() until nothing is left. */
export function refreshAllItems(db: Connection, owner: string) {
  let total = 0;
  for (let done; (done = refreshItems(db, owner));) total += done;
  return total;
}
