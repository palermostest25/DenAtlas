import { INSTANCE_ROLES, ITEM, SIDE_LIST, visibleSql } from "./atlasItems";
import type { Connection, Share } from "./atlasItems";
import { leadAmong } from "./atlasLead";
import { opinionSql, VERDICTS } from "./atlasStatements";
import type { OpinionFilter, Verdict } from "./atlasStatements";

export const STATUSES = [
  "running",
  "stopped",
  "removed",
  "undeployed",
  "unknown",
] as const;
export type Status = (typeof STATUSES)[number];

/** Everything a question can ask for. Nothing else reaches the database. */
export interface CountPlan {
  /** Projects, or each container, virtual machine and app they run as. */
  unit: "projects" | "instances";
  /** What was saved, or whatever runs at home, saved or not. */
  from: "saved" | "network";
  homelab: boolean;
  /** Also count what may or may not belong in a homelab. */
  borderline: boolean;
  /** Words an item has to be about, any of them. */
  topic: string[];
  statuses: Status[];
  /** Only look at one connected service, such as arcane. */
  where: string;
  opinions: OpinionFilter[];
  starred: boolean;
  /** Has a finished to-do about it, or is on the list given in `only`. */
  todo: "" | "any" | "open";
  archived: boolean;
  /** When it was first seen running, as ISO times. */
  since: string;
  until: string;
  /** Alternatives to this item. */
  like: string;
  group: "" | "category";
}

export const basePlan: CountPlan = {
  unit: "projects",
  from: "saved",
  homelab: false,
  borderline: false,
  topic: [],
  statuses: [],
  where: "",
  opinions: [],
  starred: false,
  todo: "",
  archived: true,
  since: "",
  until: "",
  like: "",
  group: "",
};

/** Why an item has the status it has. */
export type Reason =
  | "seen_running"
  | "seen_stopped"
  | "seen_removed"
  | "you_said"
  | "no_evidence"
  | "not_there"
  | "stale"
  | "conflict";

export interface CountRow {
  item: string;
  evidenceId: number;
  title: string;
  url: string | null;
  summary: string;
  status: Status;
  reason: Reason;
  /** When that was last known. */
  asOf: string | null;
  fit: number;
  fitWhy: string | null;
  category: string | null;
  verdict: Verdict | null;
  words: string | null;
  saidAt: string | null;
  instances: InstanceRow[];
}

export interface InstanceRow {
  evidenceId: number;
  title: string;
  url: string | null;
  state: string;
  place: string | null;
  source: string;
  seenAt: string | null;
  firstSeen: string;
}

export interface Coverage {
  scope: string;
  label: string;
  okAt: string | null;
  stale: boolean;
  problem: string | null;
}

export interface CountResult {
  plan: CountPlan;
  asOf: string;
  /** How many items the question is about, whatever their status. */
  total: number;
  breakdown: Record<Status, number>;
  /** How many have one of the statuses asked for. */
  matched: number;
  /** Items left out because they may not belong in a homelab. */
  borderline: number;
  /** Containers, virtual machines and apps behind the matched items. */
  instances: number;
  items: CountRow[];
  groups: { name: string; count: number }[];
  coverage: Coverage[];
}

interface Aggregate {
  item: string;
  saved: number;
  running: number;
  stopped: number;
  removed: number;
  stale: number;
  seenAt: string | null;
  firstSeen: string | null;
  deployedAt: string | null;
  fit: number;
  mark: string | null;
  markedAt: string | null;
  place: string | null;
  verdict: Verdict | null;
}

export interface CountOptions {
  share?: Share;
  now?: number;
  /** How old an inventory may be and still count, in hours. */
  staleHours?: number;
  /** Only these items, for a to-do list or an earlier answer. */
  only?: string[];
}

/**
 * Notes whether a service, or one host in it, could be read. Only that says
 * how much its last inventory is worth.
 */
export function recordSync(
  db: Connection,
  owner: string,
  scope: string,
  label: string,
  { at = new Date().toISOString(), problem = null as string | null } = {},
) {
  db.prepare(
    `INSERT INTO atlasSyncs(owner,scope,label,firstOkAt,okAt,triedAt,problem) VALUES (@owner,@scope,@label,@ok,@ok,@at,@problem)
     ON CONFLICT(owner,scope) DO UPDATE SET label=excluded.label,triedAt=excluded.triedAt,problem=excluded.problem,
       okAt=coalesce(excluded.okAt,okAt),firstOkAt=coalesce(firstOkAt,excluded.okAt)`,
  ).run({ owner, scope, label, at, ok: problem ? null : at, problem });
}

export function coverage(
  db: Connection,
  owner: string,
  { now = Date.now(), staleHours = 24, share = "all" }: CountOptions = {},
): Coverage[] {
  // Someone who may not see the services isn't told which there are.
  if (share !== "all") return [];
  const fresh = new Date(now - staleHours * 3600_000).toISOString();
  return (
    db
      .prepare(
        "SELECT scope,label,okAt,problem FROM atlasSyncs WHERE owner=? ORDER BY scope",
      )
      .all(owner) as Omit<Coverage, "stale">[]
  ).map((row) => ({ ...row, stale: !row.okAt || row.okAt < fresh }));
}

function settle(
  row: Aggregate,
  where: string,
  covered: boolean,
): { status: Status; reason: Reason; asOf: string | null } {
  const { running, stopped, removed, stale, mark, seenAt, markedAt } = row;
  // Something that started after the owner said it wasn't there settles it.
  // The other way around, only the owner knows which is wrong.
  const marked = !where && mark === "undeployed";
  if (
    marked &&
    (running || stopped) &&
    row.firstSeen &&
    markedAt! >= row.firstSeen
  )
    return { status: "unknown", reason: "conflict", asOf: markedAt };
  if (running)
    return { status: "running", reason: "seen_running", asOf: seenAt };
  if (stale) return { status: "unknown", reason: "stale", asOf: seenAt };
  if (stopped)
    return { status: "stopped", reason: "seen_stopped", asOf: seenAt };
  if (removed)
    return { status: "removed", reason: "seen_removed", asOf: seenAt };
  if (marked)
    return { status: "undeployed", reason: "you_said", asOf: markedAt };
  // One service only speaks for itself, and only while it can be read.
  if (where && covered)
    return { status: "undeployed", reason: "not_there", asOf: null };
  return { status: "unknown", reason: "no_evidence", asOf: null };
}

type Settled = Aggregate & ReturnType<typeof settle> & { copies: string[] };

/**
 * An app and the database next to it are one app. Containers that aren't part
 * of a saved project go by the stack they are in, on any host.
 */
function byStack(db: Connection, owner: string, rows: Settled[]) {
  const stacks = new Map(
    (
      db
        .prepare(
          `SELECT ${ITEM} item,m.stack FROM atlasMembers m JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
           WHERE m.owner=? AND m.role='container' AND m.stack IS NOT NULL`,
        )
        .all(owner) as { item: string; stack: string }[]
    ).map((row) => [row.item, row.stack]),
  );
  const apps = new Map<string, Settled>();
  const savedIn = new Map<string, Settled>();
  for (const row of rows.filter((one) => one.saved)) {
    apps.set(row.item, row);
    const stack = stacks.get(row.item);
    if (stack) savedIn.set(stack, row);
  }
  const order: Status[] = ["running", "unknown", "stopped", "removed"];
  for (const row of rows.filter((one) => !one.saved)) {
    const stack = stacks.get(row.item);
    const key = stack
      ? `stack:${stack.slice(stack.indexOf("/") + 1)}`
      : row.item;
    const app = (stack && savedIn.get(stack)) || apps.get(key);
    if (!app) apps.set(key, row);
    else {
      app.copies.push(row.item);
      if (!app.saved && order.indexOf(row.status) < order.indexOf(app.status))
        Object.assign(app, {
          status: row.status,
          reason: row.reason,
          asOf: row.asOf,
        });
    }
  }
  return [...apps.values()];
}

/**
 * Answers how many, which and why in one go, from one read of the database.
 * Every number comes from here, never from search results or a model.
 */
export function countItems(
  db: Connection,
  owner: string,
  change: Partial<CountPlan>,
  options: CountOptions = {},
): CountResult {
  const plan = { ...basePlan, ...change };
  const { share = "all", now = Date.now(), staleHours = 24, only } = options;
  const asOf = new Date(now).toISOString();
  const fresh = new Date(now - staleHours * 3600_000).toISOString();
  const roles = INSTANCE_ROLES.map((role) => `'${role}'`).join(",");
  const visible = visibleSql(share);
  const params: Record<string, string | number> = { owner, fresh };
  const having: string[] = [];
  if (plan.from === "saved") having.push("saved>0");
  else {
    having.push("running+stopped+removed+stale>0");
    // A virtual machine is only an app when the owner linked it to one.
    if (plan.unit === "projects" && plan.where !== "proxmox")
      having.push("(saved>0 OR apps>0)");
  }
  if (plan.where) params.where = `${plan.where}:`;
  const instance = `m.role IN (${roles})${plan.where ? " AND substr(r.source,1,length(@where))=@where" : ""}`;

  const filters: string[] = [];
  const words = plan.topic.flatMap(
    (topic) =>
      topic
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu)
        ?.join(" ") ?? [],
  );
  if (words.length) {
    params.match = `tenant:"${Buffer.from(owner).toString("hex")}" AND {title summary tags keywords}:(${words
      .map((word) => {
        const stem = word.length > 5 ? word.replace(/(ing|s)$/, "") : word;
        return `"${stem}"*`;
      })
      .join(" OR ")})`;
    filters.push(
      `i.item IN (SELECT ${ITEM} FROM atlasIndex JOIN atlasEvidence e ON e.rowid=atlasIndex.rowid
        JOIN atlasMembers m ON m.evidenceId=e.evidenceId JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
        WHERE atlasIndex MATCH @match AND e.owner=@owner AND ${visible})`,
    );
  }
  if (plan.starred)
    filters.push(
      `i.item IN (SELECT ${ITEM} FROM atlasReceipts r JOIN atlasEvidence e ON e.receipt=r.id AND e.owner=r.owner
        JOIN atlasMembers m ON m.evidenceId=e.evidenceId
        WHERE r.owner=@owner AND r.externalId GLOB 'starred:*' AND r.source GLOB 'github:*' AND ${visible})`,
    );
  if (plan.todo === "any")
    filters.push(
      `i.item IN (SELECT ${ITEM} FROM atlasMembers m JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
        JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
        WHERE m.owner=@owner AND m.role='task' AND ${visible}
        UNION SELECT ${ITEM} FROM atlasRelations x JOIN atlasEvidence e ON e.owner=x.owner AND e.entity=x.a
        JOIN atlasMembers m ON m.evidenceId=e.evidenceId
        WHERE x.owner=@owner AND x.kind='mentioned in' AND ${share === "all" ? "1" : "0"})`,
    );
  if (!plan.archived)
    filters.push(
      `i.item NOT IN (SELECT ${ITEM} FROM atlasKeys k JOIN atlasMembers m ON m.evidenceId=k.evidenceId
        JOIN atlasEvidence e ON e.evidenceId=k.evidenceId
        JOIN atlasRepos g ON g.owner=k.owner AND g.repoId=substr(k.key,4)
        WHERE k.owner=@owner AND k.key GLOB 'gh:*' AND m.role='repo' AND json_extract(g.meta,'$.archived')=1)`,
    );
  if (plan.opinions.length) filters.push(opinionSql(plan.opinions, "i.item"));
  if (plan.since || plan.until) {
    // Everything looks new the first time a service is read, so only what
    // turned up after that counts as deployed.
    if (plan.since) {
      params.since = plan.since;
      filters.push("deployedAt>=@since");
    }
    if (plan.until) {
      params.until = plan.until;
      filters.push("deployedAt<@until");
    }
  }
  if (plan.like) {
    params.like = plan.like;
    filters.push(
      `i.item!=@like AND i.item IN (
        SELECT ${ITEM} FROM atlasRelations x JOIN atlasEvidence e ON e.owner=x.owner AND e.entity IN (x.a,x.b)
        JOIN atlasMembers m ON m.evidenceId=e.evidenceId
        WHERE x.owner=@owner AND x.kind='alternative to' AND x.state='current' AND EXISTS (
          SELECT 1 FROM atlasEvidence e JOIN atlasMembers m ON m.evidenceId=e.evidenceId
          WHERE e.owner=x.owner AND e.entity IN (x.a,x.b) AND ${ITEM}=@like))`,
    );
  }
  if (only) {
    params.only = JSON.stringify(only);
    filters.push("i.item IN (SELECT value FROM json_each(@only))");
  }

  const rows = db
    .prepare(
      `WITH stacks AS (
         SELECT DISTINCT stack FROM atlasMembers WHERE owner=@owner AND role='stack' AND state!='removed' AND stack IS NOT NULL
       ), copies AS (
         SELECT ${ITEM} item,m.role,m.fit,r.createdAt,r.source,${instance} runs,y.okAt,y.firstOkAt,
           -- A stack that was only taken down is still installed.
           CASE WHEN m.state='removed' AND m.stack IN (SELECT stack FROM stacks) THEN 'stopped' ELSE m.state END state
         FROM atlasMembers m JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
         JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
         LEFT JOIN atlasSyncs y ON y.owner=m.owner AND y.scope=m.scope
         WHERE m.owner=@owner AND ${visible}
       ), marks AS (
         SELECT ${ITEM} item,s.kind,s.value,s.createdAt,
           row_number() OVER (PARTITION BY ${ITEM},s.kind ORDER BY s.createdAt DESC,s.revision DESC) nth
         FROM atlasStatements s JOIN atlasEvidence e ON e.evidenceId=s.evidenceId
         JOIN atlasMembers m ON m.evidenceId=e.evidenceId
         WHERE s.owner=@owner AND s.kind IN ('deploy','homelab') AND s.state='current'
       ), ${VERDICTS}, items AS (
         SELECT c.item,sum(c.role NOT IN (${SIDE_LIST})) saved,
           sum(c.role IN ('container','app')) apps,
           coalesce(sum(c.runs AND c.state='running' AND c.okAt>=@fresh),0) running,
           coalesce(sum(c.runs AND c.state='stopped' AND c.okAt>=@fresh),0) stopped,
           coalesce(sum(c.runs AND c.state='removed'),0) removed,
           coalesce(sum(c.runs AND c.state IN ('running','stopped') AND (c.okAt IS NULL OR c.okAt<@fresh)),0) stale,
           max(CASE WHEN c.runs THEN c.okAt END) seenAt,
           min(CASE WHEN c.runs AND c.state!='removed' THEN c.createdAt END) firstSeen,
           max(CASE WHEN c.runs AND c.createdAt>c.firstOkAt THEN c.createdAt END) deployedAt,
           max(c.fit) fit
         FROM copies c GROUP BY c.item
       )
       SELECT i.*,d.value mark,d.createdAt markedAt,h.value place,v.verdict,v.noted
       FROM items i
       LEFT JOIN marks d ON d.item=i.item AND d.kind='deploy' AND d.nth=1
       LEFT JOIN marks h ON h.item=i.item AND h.kind='homelab' AND h.nth=1
       LEFT JOIN verdicts v ON v.item=i.item
       WHERE ${[...having, ...filters].join(" AND ")}`,
    )
    .all(params) as Aggregate[];

  const cover = coverage(db, owner, options);
  const covered = cover.some(
    (one) =>
      (one.scope === `${plan.where}:primary` ||
        one.scope.startsWith(`${plan.where}:`)) &&
      !one.stale,
  );
  let borderline = 0;
  const settled = rows.flatMap((row): Settled[] => {
    if (plan.homelab) {
      // The owner's own word on what belongs outweighs any guess.
      if (row.place === "out") return [];
      if (row.place !== "in" && row.fit < 2) {
        if (row.fit === 1) borderline++;
        if (row.fit < 1 || !plan.borderline) return [];
      }
    }
    return [
      { ...row, ...settle(row, plan.where, covered), copies: [row.item] },
    ];
  });
  const known = plan.from === "network" ? byStack(db, owner, settled) : settled;

  const breakdown = Object.fromEntries(
    STATUSES.map((status) => [
      status,
      known.filter((row) => row.status === status).length,
    ]),
  ) as Record<Status, number>;
  const chosen = plan.statuses.length
    ? known.filter((row) => plan.statuses.includes(row.status))
    : known;
  const details = describeItems(
    db,
    owner,
    chosen.flatMap((row) => row.copies),
    share,
    plan.where,
  );
  const items = chosen
    .flatMap((row): CountRow[] => {
      const more = details.get(row.item);
      return more
        ? [
            {
              item: row.item,
              status: row.status,
              reason: row.reason,
              asOf: row.asOf,
              verdict: row.verdict ?? null,
              ...more,
              instances: row.copies.flatMap(
                (item) => details.get(item)?.instances ?? [],
              ),
              fit: row.place === "in" ? 2 : row.fit,
            },
          ]
        : [];
    })
    .sort(
      (a, b) =>
        STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status) ||
        a.title.localeCompare(b.title, "en", { sensitivity: "base" }) ||
        (a.item < b.item ? -1 : 1),
    );
  const states: Record<string, Status> = {
    running: "running",
    stopped: "stopped",
    removed: "removed",
  };
  const instances = items.reduce(
    (sum, row) =>
      sum +
      row.instances.filter(
        (one) =>
          !plan.statuses.length || plan.statuses.includes(states[one.state]),
      ).length,
    0,
  );
  const groups = plan.group
    ? [...Map.groupBy(items, (row) => row.category ?? "other")]
        .map(([name, all]) => ({ name, count: all.length }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    : [];
  return {
    plan,
    asOf,
    total: known.length,
    breakdown,
    matched: items.length,
    borderline,
    instances,
    items,
    groups,
    coverage: cover,
  };
}

/** Titles, sources and words for many items with one read. */
function describeItems(
  db: Connection,
  owner: string,
  items: string[],
  share: Share,
  where: string,
) {
  const roles: readonly string[] = INSTANCE_ROLES;
  const rows = db
    .prepare(
      `SELECT ${ITEM} item,p.lead,e.evidenceId,m.role,m.state,m.place,m.fit,m.fitWhy,m.category,
         coalesce(rec.title,e.title) title,e.url,coalesce(rec.summary,'') summary,rec.status,
         r.source,r.createdAt,y.okAt
       FROM atlasMembers m JOIN atlasEvidence e ON e.evidenceId=m.evidenceId
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       LEFT JOIN atlasProjects p ON p.id=m.projectId
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       LEFT JOIN atlasSyncs y ON y.owner=m.owner AND y.scope=m.scope
       WHERE m.owner=? AND ${visibleSql(share)} AND ${ITEM} IN (SELECT value FROM json_each(?))`,
    )
    .all(owner, JSON.stringify(items)) as {
    item: string;
    lead: number | null;
    evidenceId: number;
    role: string;
    state: string | null;
    place: string | null;
    fit: number;
    fitWhy: string | null;
    category: string | null;
    title: string;
    url: string | null;
    summary: string;
    status: string | null;
    source: string;
    createdAt: string;
    okAt: string | null;
  }[];
  const said = new Map(
    (
      db
        .prepare(
          `WITH ${VERDICTS} SELECT item,words,createdAt FROM views WHERE nth=1 AND words!='' ORDER BY createdAt`,
        )
        .all({ owner }) as { item: string; words: string; createdAt: string }[]
    ).map((row) => [row.item, row]),
  );
  return new Map(
    [...Map.groupBy(rows, (row) => row.item)].map(([item, copies]) => {
      const lead = leadAmong(copies, copies[0].lead);
      const best = copies.reduce((a, b) => (b.fit > a.fit ? b : a));
      return [
        item,
        {
          evidenceId: lead.evidenceId,
          title: lead.title,
          url: lead.url,
          summary: lead.summary,
          fit: best.fit,
          fitWhy: best.fitWhy,
          category:
            lead.category ??
            copies.find((copy) => copy.category)?.category ??
            null,
          words: said.get(item)?.words ?? null,
          saidAt: said.get(item)?.createdAt ?? null,
          instances: copies
            .filter(
              (copy) =>
                roles.includes(copy.role) &&
                (!where || copy.source.startsWith(`${where}:`)),
            )
            .map((copy) => ({
              evidenceId: copy.evidenceId,
              title: copy.title,
              url: copy.url,
              state: copy.state ?? "",
              place: copy.place,
              source: copy.source,
              seenAt: copy.okAt,
              firstSeen: copy.createdAt,
            })),
        },
      ] as const;
    }),
  );
}
