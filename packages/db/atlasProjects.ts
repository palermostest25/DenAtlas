import { randomUUID } from "node:crypto";

import type { AtlasRecord } from "./atlas";
import {
  conflicting,
  copiesOf,
  INSTANCE_ROLES,
  ITEM,
  itemOf,
  joinItems,
  keptApart,
  reasonFor,
  refreshAllItems,
  repoKey,
  repoOf,
  SIDE_LIST,
  SIDE_ROLES,
  visibleSql,
} from "./atlasItems";
import type {
  Connection,
  Copy,
  MergeDetail,
  RepoMeta,
  Share,
} from "./atlasItems";
import { leadAmong, leadOf } from "./atlasLead";
import { linkKey, repoLink } from "./atlasLinks";
import { opinionsOf } from "./atlasStatements";
import type { Verdict } from "./atlasStatements";

export interface Source {
  evidenceId: number;
  role: string;
  title: string;
  url: string | null;
  source: string;
  createdAt: string;
  why: string | null;
  reason: string | null;
  state: string | null;
  place: string | null;
}

/** What one search result shows about the project behind it. */
export interface ProjectView {
  sources: Source[];
  verdict: Verdict | null;
  /** The owner's own words, newest first. */
  words: string[];
}
export type ItemRecord = AtlasRecord & Partial<ProjectView>;

type FullCopy = Source & {
  item: string;
  lead: number | null;
  status: string | null;
  kind: string | null;
  summary: string | null;
  tagsJson: string | null;
  factsJson: string | null;
};

function fullCopies(
  db: Connection,
  owner: string,
  items: string[],
  share: Share,
) {
  if (!items.length) return [];
  const list = items.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT ${ITEM} item,p.lead,e.evidenceId,m.role,coalesce(rec.title,e.title) title,e.url,
         r.source,r.createdAt,r.why,m.reason,m.state,m.place,rec.status,rec.kind,rec.summary,rec.tagsJson,rec.factsJson
       FROM atlasMembers m
       JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       LEFT JOIN atlasProjects p ON p.id=m.projectId
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE m.evidenceId IN (
         SELECT evidenceId FROM atlasMembers WHERE projectId IN (${list})
         UNION SELECT evidenceId FROM atlasEvidence WHERE owner=? AND entity IN (${list}))
       AND e.owner=? AND ${visibleSql(share)}
       ORDER BY r.createdAt DESC,e.evidenceId DESC`,
    )
    .all(...items, owner, ...items, owner) as FullCopy[];
}

/**
 * Turns the copies a search found into what the owner knows them as: one
 * project with its best title, every place it's at and what they said of it.
 * Only copies the caller may see are used.
 */
export function dressRecords(
  db: Connection,
  owner: string,
  records: AtlasRecord[],
  share: Share = "all",
): ItemRecord[] {
  const items = records
    .filter((record) => record.evidenceId !== null)
    .map((record) => record.id);
  const byItem = Map.groupBy(
    fullCopies(db, owner, items, share),
    (copy) => copy.item,
  );
  return records.map((record) => {
    const copies = byItem.get(record.id);
    if (!copies) return record;
    const { verdict, current } = opinionsOf(db, owner, record.id);
    const view: ProjectView = {
      sources: copies.map(
        ({
          evidenceId,
          role,
          title,
          url,
          source,
          createdAt,
          why,
          reason,
          state,
          place,
        }) => ({
          evidenceId,
          role,
          title,
          url,
          source,
          createdAt,
          why,
          reason,
          state,
          place,
        }),
      ),
      verdict,
      words: [...new Set(current.map((one) => one.words).filter(Boolean))],
    };
    if (copies.length < 2) return { ...record, ...view };
    const notes = [
      ...new Set(copies.flatMap((copy) => copy.why?.trim() || [])),
    ].join("\n");
    const base = { ...record, ...view, why: notes || null };
    const lead = leadAmong(copies, copies[0].lead);
    if (lead.evidenceId === record.evidenceId) return base;
    const shown = {
      ...base,
      evidenceId: lead.evidenceId,
      title: lead.title,
      url: lead.url && /^https?:\/\//i.test(lead.url) ? lead.url : null,
    };
    if (!lead.status) return shown;
    return {
      ...shown,
      kind: (lead.kind ?? record.kind) as AtlasRecord["kind"],
      summary: lead.summary || record.summary,
      status: lead.status as AtlasRecord["status"],
      tags: [
        ...new Set([
          ...(JSON.parse(lead.tagsJson ?? "[]") as string[]),
          ...record.tags,
        ]),
      ].slice(0, 8),
      facts: JSON.parse(lead.factsJson ?? "{}") as Record<string, string>,
    };
  });
}

/** An item by any id it ever had, the way search shows it. */
export function findItem(
  db: Connection,
  owner: string,
  id: string,
  read: (evidenceId: number) => AtlasRecord | null,
  share: Share = "all",
): ItemRecord | null {
  const item = itemOf(db, owner, id);
  const copies = item ? fullCopies(db, owner, [item], share) : [];
  if (!copies.length) return null;
  const record = read(leadAmong(copies, copies[0].lead).evidenceId);
  return record && dressRecords(db, owner, [record], share)[0];
}

export interface Named {
  item: string;
  title: string;
  url: string | null;
  source: string;
}

/**
 * Items known by a name. `exact` have it as their name, `close` only mention
 * it in their title, which is never enough to act on.
 */
export function findByName(
  db: Connection,
  owner: string,
  name: string,
  share: Share = "all",
): { exact: Named[]; close: Named[] } {
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const wanted = squash(name);
  if (!wanted || words.length > 12) return { exact: [], close: [] };
  const rows = db
    .prepare(
      `SELECT ${ITEM} item,m.role,coalesce(rec.title,e.title) title,e.title first,e.url
       FROM atlasIndex JOIN atlasEvidence e ON e.rowid=atlasIndex.rowid
       JOIN atlasMembers m ON m.evidenceId=e.evidenceId
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE atlasIndex MATCH ? AND e.owner=? AND ${visibleSql(share)} ORDER BY rank LIMIT 300`,
    )
    .all(
      `tenant:"${Buffer.from(owner).toString("hex")}" AND {title keywords body}:(${words
        .map((word) => `"${word}"*`)
        .join(" AND ")} OR "${words.join("")}"*)`,
      owner,
    ) as {
    item: string;
    role: string;
    title: string;
    first: string;
    url: string | null;
  }[];
  const exact = new Map<string, string>();
  const close = new Map<string, string>();
  for (const { item, role, title, first, url } of rows) {
    const repo = url && URL.canParse(url) ? repoLink(url) : null;
    const names = [title, first].flatMap((text) => [
      text,
      text.split(/\s+[–—|·-]\s+|\s*[:(]\s*/)[0],
    ]);
    if (repo && !repo.path) names.push(repo.repo, repo.repo.split("/")[1]);
    if (names.some((one) => squash(one) === wanted)) {
      if (!exact.has(item) || SIDE_ROLES.includes(exact.get(item)!))
        exact.set(item, role);
    } else if (words.every((word) => title.toLowerCase().includes(word)))
      close.set(item, role);
  }
  // Something saved goes before what runs under the same name.
  const saved = [...exact].filter(([, role]) => !SIDE_ROLES.includes(role));
  const describe = (items: string[]) =>
    items.slice(0, 8).flatMap((item) => nameOf(db, owner, item, share) ?? []);
  return {
    exact: describe((saved.length ? saved : [...exact]).map(([item]) => item)),
    close: describe([...close.keys()].filter((item) => !exact.has(item))),
  };
}

/** Items at an address, or for a repository's address, its project. */
export function findByLink(
  db: Connection,
  owner: string,
  address: string,
  share: Share = "all",
): Named[] {
  const repo = repoLink(address);
  const link = linkKey(address);
  const keys = [
    ...(repo && !repo.path ? [repoKey(db, owner, repo.repo)] : []),
    ...(link ? [`link:${link}`] : []),
  ];
  if (!keys.length) return [];
  const rows = db
    .prepare(
      `SELECT DISTINCT ${ITEM} item FROM atlasKeys k JOIN atlasMembers m ON m.evidenceId=k.evidenceId
       JOIN atlasEvidence e ON e.evidenceId=k.evidenceId JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       WHERE k.owner=? AND k.key IN (${keys.map(() => "?").join(",")}) AND ${visibleSql(share)} LIMIT 8`,
    )
    .all(owner, ...keys) as { item: string }[];
  return rows.flatMap(({ item }) => nameOf(db, owner, item, share) ?? []);
}

/** How an item is called, and where it's from. */
export function nameOf(
  db: Connection,
  owner: string,
  item: string,
  share: Share = "all",
): Named | null {
  const copies = fullCopies(db, owner, [item], share);
  if (!copies.length) return null;
  const { title, url, source } = leadAmong(copies, copies[0].lead);
  return { item, title, url, source };
}

export interface Related {
  item: string;
  title: string;
  url: string | null;
  kind: string;
  /** Whether the relation is written from the other item's side. */
  back: boolean;
  why: string;
  confirmed: boolean;
  id?: string;
}

/** Known relations first, then items that share the least common tags. */
export function relatedTo(
  db: Connection,
  owner: string,
  item: string,
  share: Share = "all",
  limit = 6,
): Related[] {
  const entities = [
    ...new Set(copiesOf(db, owner, item).map((copy) => copy.entity)),
  ];
  const found: Related[] = [];
  const seen = new Set([item]);
  const read = db.prepare(
    `SELECT id,a,b,kind,why,confirmed FROM atlasRelations
     WHERE owner=? AND state='current' AND (a=? OR b=?) ORDER BY confirmed DESC,seenAt DESC LIMIT 50`,
  );
  for (const entity of entities)
    for (const row of read.all(owner, entity, entity) as {
      id: string;
      a: string;
      b: string;
      kind: string;
      why: string;
      confirmed: number;
    }[]) {
      const back = row.b === entity;
      const other = itemOf(db, owner, back ? row.a : row.b);
      if (!other || seen.has(other)) continue;
      const named = nameOf(db, owner, other, share);
      if (!named) continue;
      seen.add(other);
      found.push({
        id: row.id,
        item: other,
        title: named.title,
        url: named.url,
        kind: row.kind,
        back,
        why: row.why,
        confirmed: !!row.confirmed,
      });
    }
  const marks = entities.map(() => "?").join(",");
  const alike = db
    .prepare(
      `WITH mine AS (
         SELECT DISTINCT t.tag FROM atlasTags t JOIN atlasEvidence e ON e.evidenceId=t.evidenceId
         WHERE t.owner=? AND e.entity IN (${marks})
       ), common AS (
         SELECT tag,count(*) uses FROM atlasTags WHERE owner=? AND tag IN (SELECT tag FROM mine) GROUP BY tag
       )
       SELECT ${ITEM} item,sum(1.0/common.uses) weight,group_concat(DISTINCT t.tag) shared
       FROM atlasTags t JOIN common ON common.tag=t.tag
       JOIN atlasMembers m ON m.evidenceId=t.evidenceId
       JOIN atlasEvidence e ON e.evidenceId=t.evidenceId
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       WHERE t.owner=? AND common.uses<=60 AND m.role NOT IN (${SIDE_LIST}) AND ${visibleSql(share)}
       GROUP BY ${ITEM} HAVING count(DISTINCT t.tag)>1 ORDER BY weight DESC LIMIT 20`,
    )
    .all(owner, ...entities, owner, owner) as {
    item: string;
    shared: string;
  }[];
  // What the owner thinks of them only decides between similar ones.
  const liking = (other: string) =>
    ["dislike", "meh", null, "like", "love"].indexOf(
      opinionsOf(db, owner, other).verdict?.replace("mixed", "") || null,
    );
  const ranked = alike
    .map((row) => ({ ...row, liking: liking(row.item) }))
    .filter((row) => row.liking > 0)
    .sort((a, b) => Number(b.liking > 1) - Number(a.liking > 1));
  for (const { item: other, shared } of ranked) {
    if (found.length >= limit) break;
    const named = !seen.has(other) && nameOf(db, owner, other, share);
    if (!named) continue;
    seen.add(other);
    found.push({
      item: other,
      title: named.title,
      url: named.url,
      kind: "similar",
      back: false,
      why: shared.split(",").slice(0, 4).join(", "),
      confirmed: false,
    });
  }
  return found;
}

/** Records the owner's own word on how two items relate. */
export function confirmRelation(
  db: Connection,
  owner: string,
  a: string,
  b: string,
  kind: string,
  on: boolean,
) {
  const [left, right] = [a, b].map((item) => {
    const copies = copiesOf(db, owner, itemOf(db, owner, item) ?? "");
    return copies.length ? leadOf(db, owner, copies).entity : null;
  });
  if (!left || !right || left === right) return false;
  db.prepare(
    `INSERT INTO atlasRelations(id,owner,a,b,kind,why,confirmed,state,seenAt) VALUES (?,?,?,?,?,'You said so',1,?,?)
     ON CONFLICT(owner,a,b,kind) DO UPDATE SET confirmed=1,why=excluded.why,state=excluded.state,seenAt=excluded.seenAt`,
  ).run(
    randomUUID(),
    owner,
    left,
    right,
    kind,
    on ? "current" : "rejected",
    new Date().toISOString(),
  );
  return true;
}

/** Facts GitHub gave about the repositories in an item. */
export function repoFacts(db: Connection, owner: string, item: string) {
  const ids = db
    .prepare(
      `SELECT DISTINCT substr(k.key,4) id FROM atlasKeys k JOIN atlasMembers m ON m.evidenceId=k.evidenceId
       JOIN atlasEvidence e ON e.evidenceId=k.evidenceId
       WHERE k.owner=? AND k.key GLOB 'gh:*' AND m.role='repo' AND ${ITEM}=?`,
    )
    .all(owner, item) as { id: string }[];
  return ids.flatMap(({ id }) => {
    const repo = repoOf(db, owner, id);
    return repo
      ? [
          {
            name: repo.name,
            site: repo.site,
            ...(JSON.parse(repo.meta) as RepoMeta),
          },
        ]
      : [];
  });
}

export interface Match {
  id: string;
  sure: boolean;
  reason: string;
  detail: string | null;
  state: string;
  a: { item: string; title: string; url: string | null; sources: number };
  b: { item: string; title: string; url: string | null; sources: number };
}

const squash = (text: string) =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const COMMON =
  /^(app|web|server|api|docker|frontend|backend|homepage|dashboard|index|home|main|test|demo|docs|worker|proxy|database|redis|postgres|postgresql|mariadb|mysql|db|github|website)$/;

/**
 * Looks through everything saved for copies of the same project. Nothing is
 * grouped: certain matches and guesses are only listed for the owner.
 */
export function scanLibrary(db: Connection, owner: string) {
  refreshAllItems(db, owner);
  const now = new Date().toISOString();
  const rows = db
    .prepare(
      `SELECT ${ITEM} item,e.evidenceId,e.entity,coalesce(rec.title,e.title) title,e.url,m.role,m.stack,m.place,
         r.externalId,group_concat(k.key,char(31)) keys
       FROM atlasMembers m JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       LEFT JOIN atlasKeys k ON k.evidenceId=m.evidenceId
       WHERE m.owner=? AND m.role NOT IN ('ui','host','note') GROUP BY m.evidenceId`,
    )
    .all(owner) as {
    item: string;
    evidenceId: number;
    entity: string;
    title: string;
    url: string | null;
    role: string;
    stack: string | null;
    place: string | null;
    externalId: string | null;
    keys: string | null;
  }[];
  type Row = (typeof rows)[number];
  const instance = (row: Row) =>
    (INSTANCE_ROLES as readonly string[]).includes(row.role);
  const main = (row: Row) => ["repo", "site", "link"].includes(row.role);
  const byKey = new Map<string, Row[]>();
  const byName = new Map<string, Row[]>();
  const add = (map: Map<string, Row[]>, key: string, row: Row) => {
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  };
  for (const row of rows) {
    for (const key of row.keys?.split("\x1f") ?? [])
      if (!key.startsWith("in:")) add(byKey, key.replace(/^ref:/, ""), row);
    const names = main(row)
      ? [
          row.role === "repo" && row.url
            ? (new URL(row.url).pathname.split("/")[2] ?? "")
            : "",
          row.title,
        ]
      : instance(row)
        ? [
            row.stack?.split("/").slice(1).join("/") ?? "",
            row.externalId?.split(":").at(-1) ?? "",
            row.title,
          ]
        : [];
    for (const name of new Set(names.map(squash)))
      if (name.length > 3 && !COMMON.test(name)) add(byName, name, row);
  }
  // A homepage GitHub lists isn't proof until the site links back.
  const homepages = db
    .prepare(
      `SELECT repoId,name,json_extract(meta,'$.homepage') homepage FROM atlasRepos
       WHERE owner=? AND site IS NULL AND json_extract(meta,'$.homepage') IS NOT NULL`,
    )
    .all(owner) as { repoId: string; name: string; homepage: string }[];

  const found = new Map<
    string,
    { a: Row; b: Row; sure: boolean; reason: string; detail: string }
  >();
  const propose = (
    a: Row,
    b: Row,
    sure: boolean,
    reason: string,
    detail: string,
  ) => {
    if (a.item === b.item || a.entity === b.entity) return;
    const key = [a.item, b.item].sort().join();
    const known = found.get(key);
    if (known && (known.sure || !sure)) return;
    found.set(key, { a, b, sure, reason, detail });
  };
  const rank = (row: Row) =>
    ["repo", "site", "link", "part"].indexOf(row.role) + 1 || 9;
  for (const [key, list] of byKey) {
    const [hub, ...others] = list.sort(
      (a, b) => rank(a) - rank(b) || a.evidenceId - b.evidenceId,
    );
    if (rank(hub) === 9) continue;
    for (const row of others) {
      if (key.startsWith("image:") && !instance(row)) continue;
      if (row.role === "task") {
        const refs = row.keys
          ?.split("\x1f")
          .filter((k) => k.startsWith("ref:"));
        // One that names several things is about none of them alone.
        if (refs?.length !== 1) continue;
        propose(hub, row, true, "The to-do was about it", key);
      } else propose(hub, row, true, reasonFor(key), key);
    }
  }
  for (const { repoId, name, homepage } of homepages) {
    const repo = byKey.get(`gh:${repoId}`)?.find((row) => row.role === "repo");
    const url = URL.parse(homepage);
    if (!repo || !url) continue;
    const key = `link:${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}${url.hash}`;
    for (const site of byKey.get(key) ?? [])
      if (main(site))
        propose(repo, site, false, "GitHub lists this as its website", name);
  }
  for (const [name, list] of byName) {
    const mains = [
      ...new Map(
        list.filter(main).map((row) => [row.item, row] as const),
      ).values(),
    ];
    // A name many things share says nothing about any of them.
    if (mains.length > 3) continue;
    const [hub, ...others] = mains.sort((a, b) => rank(a) - rank(b));
    if (!hub) continue;
    for (const row of others)
      // Two repositories with one name are two projects, often a fork.
      if (!(hub.role === "repo" && row.role === "repo"))
        propose(hub, row, false, "Same name", name);
    if (mains.length === 1)
      for (const row of list.filter(instance).slice(0, 6))
        propose(
          hub,
          row,
          false,
          "Same name as something you run",
          [row.title, row.place].filter(Boolean).join(" · "),
        );
  }

  const write = db.prepare(
    `INSERT INTO atlasMatches(id,owner,a,b,sure,reason,detail,updatedAt) VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(owner,a,b) DO UPDATE SET sure=excluded.sure,reason=excluded.reason,
       detail=excluded.detail,updatedAt=excluded.updatedAt,
       state=CASE WHEN state='applied' THEN 'open' ELSE state END`,
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const { a, b, sure, reason, detail } of found.values()) {
      const [left, right] = [
        copiesOf(db, owner, a.item),
        copiesOf(db, owner, b.item),
      ];
      if (
        keptApart(db, owner, left, right) ||
        conflicting(db, owner, left, right)
      )
        continue;
      write.run(
        randomUUID(),
        owner,
        a.entity,
        b.entity,
        Number(sure),
        reason,
        detail,
        now,
      );
    }
    db.prepare(
      "DELETE FROM atlasMatches WHERE owner=? AND state='open' AND updatedAt!=?",
    ).run(owner, now);
    db.prepare(
      `INSERT INTO atlasOrganisation(owner,scan) VALUES (?,?)
       ON CONFLICT(owner) DO UPDATE SET scan=excluded.scan`,
    ).run(owner, JSON.stringify({ at: now, looked: rows.length }));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listMatches(
  db: Connection,
  owner: string,
  states = ["open"],
  limit = 500,
): Match[] {
  const rows = db
    .prepare(
      `SELECT id,a,b,sure,reason,detail,state FROM atlasMatches
       WHERE owner=? AND state IN (${states.map(() => "?").join(",")})
       ORDER BY sure DESC,reason,updatedAt DESC LIMIT ?`,
    )
    .all(owner, ...states, limit) as {
    id: string;
    a: string;
    b: string;
    sure: number;
    reason: string;
    detail: string | null;
    state: string;
  }[];
  const side = (entity: string) => {
    const item = itemOf(db, owner, entity);
    const copies = item ? fullCopies(db, owner, [item], "all") : [];
    if (!item || !copies.length) return null;
    const { title, url } =
      copies.length > 1 ? leadAmong(copies, copies[0].lead) : copies[0];
    return { item, title, url, sources: copies.length };
  };
  return rows.flatMap(({ a, b, sure, ...row }) => {
    const [left, right] = [side(a), side(b)];
    if (!left || !right) return [];
    if (left.item === right.item && row.state === "open") return [];
    return [{ ...row, sure: !!sure, a: left, b: right }];
  });
}

/** Groups the chosen matches. Returns how many it could. */
export function applyMatches(db: Connection, owner: string, ids: string[]) {
  const read = db.prepare(
    "SELECT a,b,reason,sure FROM atlasMatches WHERE owner=? AND id=? AND state IN ('open','undone')",
  );
  const set = db.prepare(
    "UPDATE atlasMatches SET state='applied',updatedAt=? WHERE owner=? AND id=?",
  );
  let applied = 0;
  const changes: string[] = [];
  for (const id of ids) {
    const match = read.get(owner, id) as
      | { a: string; b: string; reason: string; sure: number }
      | undefined;
    const a = match && itemOf(db, owner, match.a);
    const b = match && itemOf(db, owner, match.b);
    if (!match || !a || !b) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (a !== b) {
        const [left, right] = [copiesOf(db, owner, a), copiesOf(db, owner, b)];
        if (
          conflicting(db, owner, left, right) ||
          keptApart(db, owner, left, right)
        ) {
          db.exec("ROLLBACK");
          continue;
        }
        const change = joinItems(db, owner, [a, b], {
          reason: match.reason,
          confirmed: true,
        });
        if (change) changes.push(change.id);
      }
      set.run(new Date().toISOString(), owner, id);
      applied++;
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return { applied, changes };
}

/** Remembers that two sets of copies aren't the same, whatever comes later. */
export function separate(
  db: Connection,
  owner: string,
  a: string[],
  b: string[],
) {
  const now = new Date().toISOString();
  const flip = db.prepare(
    "UPDATE atlasMatches SET state='separate',updatedAt=? WHERE owner=? AND a=? AND b=?",
  );
  const write = db.prepare(
    `INSERT INTO atlasMatches(id,owner,a,b,sure,reason,state,updatedAt) VALUES (?,?,?,?,0,'You keep these apart','separate',?)
     ON CONFLICT(owner,a,b) DO UPDATE SET state='separate',updatedAt=excluded.updatedAt`,
  );
  for (const x of new Set(a))
    for (const y of new Set(b))
      if (x !== y && !flip.run(now, owner, y, x).changes)
        write.run(randomUUID(), owner, x, y, now);
}

export function keepApart(db: Connection, owner: string, id: string) {
  const match = db
    .prepare("SELECT a,b FROM atlasMatches WHERE owner=? AND id=?")
    .get(owner, id) as { a: string; b: string } | undefined;
  if (!match) return false;
  separate(db, owner, [match.a], [match.b]);
  return true;
}

/** Lets a pair that was kept apart be suggested again. */
export function allowMatch(db: Connection, owner: string, id: string) {
  return (
    db
      .prepare(
        "DELETE FROM atlasMatches WHERE owner=? AND id=? AND state='separate'",
      )
      .run(owner, id).changes === 1
  );
}

/** Asks which part a view was about, once its project came apart. */
function reviewStatements(
  db: Connection,
  owner: string,
  project: string,
  since: string,
) {
  db.prepare(
    `UPDATE atlasStatements SET state='review' WHERE owner=? AND target=? AND state='current' AND kind='opinion' AND createdAt>=?`,
  ).run(owner, project, since);
}

/**
 * Takes a grouping apart again. Every copy goes back to where it was, along
 * with what was said about it. Edits made since stay on the copy they're on.
 */
export function undoChange(db: Connection, owner: string, id: string) {
  const change = db
    .prepare(
      "SELECT detail,createdAt FROM atlasChanges WHERE owner=? AND id=? AND undoneAt IS NULL",
    )
    .get(owner, id) as { detail: string; createdAt: string } | undefined;
  if (!change) return false;
  const { project, kept, moved } = JSON.parse(change.detail) as MergeDetail;
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const members = copiesOf(db, owner, project);
    // By address as well, since a sync may have replaced the copy itself.
    const from = new Map(moved.map((move) => [move.entity, move.from]));
    // Something grouped with it later stays with what the project began as.
    const later = members.some(
      (copy) => !from.has(copy.entity) && !kept.includes(copy.entity),
    );
    if (later) for (const entity of kept) from.delete(entity);
    const back = members.filter((copy) => from.has(copy.entity));
    const rest = members.filter((copy) => !from.has(copy.entity));
    const exists = db.prepare("SELECT 1 FROM atlasProjects WHERE id=?");
    const move = db.prepare(
      "UPDATE atlasMembers SET projectId=?,reason=NULL,confirmed=0 WHERE evidenceId=? AND owner=?",
    );
    for (const copy of back) {
      const target = from.get(copy.entity) ?? null;
      move.run(
        target && exists.get(target) ? target : null,
        copy.evidenceId,
        owner,
      );
    }
    const groups = Map.groupBy(
      back,
      (copy) => from.get(copy.entity) ?? copy.entity,
    );
    const sides = [...groups.values(), ...(rest.length ? [rest] : [])].map(
      (copies) => copies.map((copy) => copy.entity),
    );
    for (let i = 0; i < sides.length; i++)
      for (let j = i + 1; j < sides.length; j++)
        separate(db, owner, sides[i], sides[j]);
    reviewStatements(db, owner, project, change.createdAt);
    db.prepare("UPDATE atlasChanges SET undoneAt=? WHERE id=?").run(now, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}

/** Takes one source out of its project and keeps it out. */
export function takeOut(db: Connection, owner: string, evidenceId: number) {
  const copy = db
    .prepare(
      `SELECT m.projectId,e.entity FROM atlasMembers m JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
       WHERE m.owner=? AND m.evidenceId=?`,
    )
    .get(owner, evidenceId) as
    | { projectId: string | null; entity: string }
    | undefined;
  if (!copy?.projectId) return false;
  const members = copiesOf(db, owner, copy.projectId);
  const rest = members.filter((other) => other.entity !== copy.entity);
  if (!rest.length) return false;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE atlasMembers SET projectId=NULL,reason=NULL,confirmed=0 WHERE projectId=?
       AND evidenceId IN (SELECT evidenceId FROM atlasEvidence WHERE owner=? AND entity=?)`,
    ).run(copy.projectId, owner, copy.entity);
    separate(
      db,
      owner,
      [copy.entity],
      rest.map((other) => other.entity),
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}

/** Groups two items because the owner says so, even if they were kept apart. */
export function linkItems(
  db: Connection,
  owner: string,
  project: string,
  other: string,
) {
  const [a, b] = [itemOf(db, owner, project), itemOf(db, owner, other)];
  if (!a || !b || a === b) return null;
  const [left, right] = [copiesOf(db, owner, a), copiesOf(db, owner, b)];
  if (conflicting(db, owner, left, right)) return null;
  db.exec("BEGIN IMMEDIATE");
  try {
    const free = db.prepare(
      "DELETE FROM atlasMatches WHERE owner=? AND state='separate' AND ((a=? AND b=?) OR (a=? AND b=?))",
    );
    for (const x of left)
      for (const y of right)
        free.run(owner, x.entity, y.entity, y.entity, x.entity);
    const change = joinItems(db, owner, [a, b], {
      reason: "You linked it",
      confirmed: true,
    });
    db.exec("COMMIT");
    return change;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Chooses the source whose title and address stand for the project. */
export function chooseLead(db: Connection, owner: string, evidenceId: number) {
  return (
    db
      .prepare(
        `UPDATE atlasProjects SET lead=? WHERE owner=? AND id=(
           SELECT projectId FROM atlasMembers WHERE evidenceId=? AND owner=?)`,
      )
      .run(evidenceId, owner, evidenceId, owner).changes === 1
  );
}

export function recentChanges(db: Connection, owner: string, limit = 30) {
  return db
    .prepare(
      `SELECT id,kind,title,createdAt,undoneAt FROM atlasChanges WHERE owner=?
       ORDER BY createdAt DESC,rowid DESC LIMIT ?`,
    )
    .all(owner, limit) as {
    id: string;
    kind: string;
    title: string;
    createdAt: string;
    undoneAt: string | null;
  }[];
}

/** Things that run at home and could be what a project is deployed as. */
export function possibleInstances(
  db: Connection,
  owner: string,
  words: string,
  limit = 20,
) {
  const like = `%${words.replace(/[%_\\]/g, "\\$&")}%`;
  return db
    .prepare(
      `SELECT ${ITEM} item,coalesce(rec.title,e.title) title,e.url,m.role,m.state,m.place
       FROM atlasMembers m JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE m.owner=? AND m.role IN ('container','guest','app')
         AND (coalesce(rec.title,e.title) LIKE ? ESCAPE '\\' OR r.externalId LIKE ? ESCAPE '\\' OR m.stack LIKE ? ESCAPE '\\')
       ORDER BY m.state!='running',title COLLATE NOCASE LIMIT ?`,
    )
    .all(owner, like, like, like, limit) as {
    item: string;
    title: string;
    url: string | null;
    role: string;
    state: string | null;
    place: string | null;
  }[];
}

export type { Copy };
