import { copiesOf, itemOf, ITEM } from "./atlasItems";
import type { Connection, Copy } from "./atlasItems";
import { leadOf } from "./atlasLead";

export const REACTIONS = ["love", "like", "meh", "dislike"] as const;
export type Reaction = (typeof REACTIONS)[number];
/** What several views come to: one of them, or no clear one. */
export type Verdict = Reaction | "mixed";
export type StatementKind = "opinion" | "deploy" | "homelab";

export interface Statement {
  id: string;
  requestId: string;
  kind: StatementKind;
  value: string | null;
  scope: string;
  versus: string | null;
  words: string;
  origin: string;
  revision: number;
  state: "current" | "past" | "cleared" | "undone" | "review";
  createdAt: string;
}

/** Someone else, or another device, changed it since it was read. */
export class ConflictError extends Error {
  constructor(readonly revision: number) {
    super("This was changed since you opened it. Check it and try again.");
  }
}
export class NoSuchItemError extends Error {
  constructor() {
    super("That item isn't saved anymore.");
  }
}

const COLUMNS =
  "s.id,s.requestId,s.kind,s.value,s.scope,s.versus,s.words,s.origin,s.revision,s.state,s.createdAt";

/**
 * Each item's verdict, for use in a WITH list. The latest view for each use
 * counts, and one about the whole item outweighs those about a part of it.
 */
export const VERDICTS = `views AS (
    SELECT ${ITEM} item,s.value,s.scope,s.words,s.createdAt,
      row_number() OVER (PARTITION BY ${ITEM},s.scope ORDER BY s.createdAt DESC,s.revision DESC) nth
    FROM atlasStatements s JOIN atlasEvidence e ON e.evidenceId=s.evidenceId
    JOIN atlasMembers m ON m.evidenceId=e.evidenceId
    WHERE s.owner=@owner AND s.kind='opinion' AND s.state='current'
  ), verdicts AS (
    SELECT item,CASE
      WHEN max(scope='' AND value IS NOT NULL) THEN max(CASE WHEN scope='' THEN value END)
      WHEN count(value)=0 THEN NULL
      WHEN sum(value IN ('love','like'))=count(value) THEN CASE WHEN sum(value='love') THEN 'love' ELSE 'like' END
      WHEN sum(value IN ('meh','dislike'))=count(value) THEN CASE WHEN sum(value='dislike') THEN 'dislike' ELSE 'meh' END
      ELSE 'mixed' END verdict,
      max(words!='') noted
    FROM views WHERE nth=1 GROUP BY item)`;

export const OPINION_FILTERS = [
  ...REACTIONS,
  "mixed",
  "none",
  "noted",
  "changed",
] as const;
/** A verdict, none at all, any words, or a change of mind. */
export type OpinionFilter = (typeof OPINION_FILTERS)[number];

/** Whether an item has one of these opinions. Needs VERDICTS and @owner. */
export function opinionSql(filters: readonly OpinionFilter[], item: string) {
  const verdicts = OPINION_FILTERS.slice(0, 5).filter((one) =>
    filters.includes(one),
  );
  const any = verdicts.length
    ? [
        `${item} IN (SELECT item FROM verdicts WHERE verdict IN (${verdicts.map((one) => `'${one}'`).join(",")}))`,
      ]
    : [];
  if (filters.includes("none"))
    any.push(
      `${item} NOT IN (SELECT item FROM verdicts WHERE verdict IS NOT NULL)`,
    );
  if (filters.includes("noted"))
    any.push(`${item} IN (SELECT item FROM verdicts WHERE noted=1)`);
  if (filters.includes("changed"))
    any.push(
      `${item} IN (SELECT ${ITEM} FROM atlasStatements s JOIN atlasEvidence e ON e.evidenceId=s.evidenceId
        JOIN atlasMembers m ON m.evidenceId=e.evidenceId
        WHERE s.owner=@owner AND s.kind='opinion' AND s.state='past' AND s.value IS NOT NULL AND s.value IS NOT (
          SELECT now.value FROM atlasStatements now WHERE now.evidenceId=s.evidenceId AND now.kind='opinion'
            AND now.scope=s.scope AND now.state='current' LIMIT 1))`,
    );
  return `(${any.join(" OR ") || "1"})`;
}

function statementsOf(
  db: Connection,
  owner: string,
  copies: Copy[],
  kind: StatementKind,
) {
  const read = db.prepare(
    `SELECT ${COLUMNS} FROM atlasStatements s WHERE s.evidenceId=? AND s.owner=? AND s.kind=?`,
  );
  return copies
    .flatMap((copy) => read.all(copy.evidenceId, owner, kind) as Statement[])
    .sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || b.revision - a.revision,
    );
}

const revisionOf = (all: Statement[]) =>
  all.reduce((highest, one) => Math.max(highest, one.revision), 0);

export interface Opinions {
  verdict: Verdict | null;
  revision: number;
  current: Statement[];
  history: Statement[];
}

/** What the owner thinks of an item now, and what they said before. */
export function opinionsOf(
  db: Connection,
  owner: string,
  item: string,
): Opinions {
  const all = statementsOf(db, owner, copiesOf(db, owner, item), "opinion");
  const current: Statement[] = [];
  for (const one of all)
    if (
      one.state === "current" &&
      !current.some((other) => other.scope === one.scope)
    )
      current.push(one);
  const rated = current.filter((one) => one.value);
  const good = rated.filter((one) => ["love", "like"].includes(one.value!));
  const pick = (first: Reaction, second: Reaction) =>
    rated.some((one) => one.value === first) ? first : second;
  const overall = rated.find((one) => !one.scope)?.value as Reaction;
  return {
    verdict:
      overall ??
      (!rated.length
        ? null
        : good.length === rated.length
          ? pick("love", "like")
          : good.length
            ? "mixed"
            : pick("dislike", "meh")),
    revision: revisionOf(all),
    current,
    history: all,
  };
}

export interface Say {
  requestId: string;
  item: string;
  kind?: StatementKind;
  /** Without a value, a note leaves the verdict it has as it is. */
  parts: { value?: string | null; scope?: string; versus?: string | null }[];
  words?: string;
  origin: string;
  /** The revision the owner saw, to notice a change from elsewhere. */
  expected?: number;
}

const tidyScope = (scope = "") =>
  scope.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 80);

/**
 * Saves what the owner said about an item, and reads it back. Repeating a
 * request changes nothing. What it replaces is kept as history.
 */
export function say(
  db: Connection,
  owner: string,
  {
    requestId,
    item,
    kind = "opinion",
    parts,
    words = "",
    origin,
    expected,
  }: Say,
  now = new Date().toISOString(),
) {
  const id = itemOf(db, owner, item);
  if (!id) throw new NoSuchItemError();
  const copies = copiesOf(db, owner, id);
  const known = db.prepare(
    "SELECT 1 FROM atlasStatements WHERE owner=? AND (requestId=? OR endedBy=?) LIMIT 1",
  );
  if (!known.get(owner, requestId, requestId)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const all = statementsOf(db, owner, copies, kind);
      const revision = revisionOf(all);
      if (expected !== undefined && expected !== revision)
        throw new ConflictError(revision);
      const lead = leadOf(db, owner, copies);
      const end = db.prepare(
        "UPDATE atlasStatements SET state='past',endedBy=? WHERE id=?",
      );
      const insert = db.prepare(
        `INSERT INTO atlasStatements(id,owner,requestId,target,entity,evidenceId,kind,value,scope,versus,words,origin,revision,createdAt)
         VALUES (lower(hex(randomblob(16))),?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const part of parts) {
        const scope = tidyScope(part.scope);
        const before = all.filter(
          (one) => one.state === "current" && one.scope === scope,
        );
        for (const one of before) end.run(requestId, one.id);
        insert.run(
          owner,
          requestId,
          id,
          lead.entity,
          lead.evidenceId,
          kind,
          part.value === undefined ? (before[0]?.value ?? null) : part.value,
          scope,
          part.versus ?? null,
          words.trim().slice(0, 2000),
          origin,
          revision + 1,
          now,
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const saved = db
    .prepare(
      `SELECT ${COLUMNS} FROM atlasStatements s WHERE s.owner=? AND s.requestId=?`,
    )
    .all(owner, requestId) as Statement[];
  if (saved.length < parts.length)
    throw new Error("The change couldn't be read back.");
  return { item: id, saved };
}

/** Takes the current views off an item. They stay in its history. */
export function clearStatements(
  db: Connection,
  owner: string,
  item: string,
  requestId: string,
  kind: StatementKind = "opinion",
  expected?: number,
) {
  const all = statementsOf(db, owner, copiesOf(db, owner, item), kind);
  const revision = revisionOf(all);
  if (expected !== undefined && expected !== revision)
    throw new ConflictError(revision);
  const end = db.prepare(
    "UPDATE atlasStatements SET state='cleared',endedBy=? WHERE id=?",
  );
  const current = all.filter((one) => one.state === "current");
  for (const one of current) end.run(requestId, one.id);
  return current.length;
}

/**
 * Takes back one request: what it said goes, and what it replaced or cleared
 * returns, unless something newer has been said about the same thing.
 */
export function undoStatements(
  db: Connection,
  owner: string,
  requestId: string,
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const said = db
      .prepare(
        `UPDATE atlasStatements SET state='undone' WHERE owner=? AND requestId=? AND state='current'`,
      )
      .run(owner, requestId).changes;
    const replaced = db
      .prepare(
        "SELECT id,evidenceId,kind,scope FROM atlasStatements WHERE owner=? AND endedBy=? AND state IN ('past','cleared')",
      )
      .all(owner, requestId) as {
      id: string;
      evidenceId: number | null;
      kind: string;
      scope: string;
    }[];
    const taken = db.prepare(
      "SELECT 1 FROM atlasStatements WHERE owner=? AND evidenceId IS ? AND kind=? AND scope=? AND state='current'",
    );
    let back = 0;
    for (const one of replaced)
      if (!taken.get(owner, one.evidenceId, one.kind, one.scope))
        back += db
          .prepare(
            "UPDATE atlasStatements SET state='current',endedBy=NULL WHERE id=?",
          )
          .run(one.id).changes;
    db.exec("COMMIT");
    return said + back > 0;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Deletes everything the owner ever said about an item, for good. */
export function forgetStatements(db: Connection, owner: string, item: string) {
  const all = statementsOf(db, owner, copiesOf(db, owner, item), "opinion");
  db.exec("BEGIN IMMEDIATE");
  try {
    const remove = db.prepare("DELETE FROM atlasStatements WHERE id=?");
    // The conversation it was said in would still hold the words.
    const chat = db.prepare(
      `DELETE FROM chatMessages WHERE chatId=? AND (
         (role='user' AND content=?) OR (role='assistant' AND json_extract(content,'$.question')=?))`,
    );
    for (const { id, words } of all) {
      remove.run(id);
      if (words) chat.run(`atlas:${owner}`, words, words);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return all.length;
}

/** Views that could be about either half of a project that was split. */
export function statementsToReview(db: Connection, owner: string) {
  return db
    .prepare(
      `SELECT ${COLUMNS},s.target FROM atlasStatements s
       WHERE s.owner=? AND s.state='review' ORDER BY s.createdAt DESC LIMIT 50`,
    )
    .all(owner) as (Statement & { target: string })[];
}

/** Says which item a view that needs review was about. */
export function settleStatement(
  db: Connection,
  owner: string,
  id: string,
  item: string,
) {
  const copies = copiesOf(db, owner, itemOf(db, owner, item) ?? "");
  if (!copies.length) throw new NoSuchItemError();
  const lead = leadOf(db, owner, copies);
  return (
    db
      .prepare(
        "UPDATE atlasStatements SET state='current',target=?,entity=?,evidenceId=? WHERE owner=? AND id=? AND state='review'",
      )
      .run(item, lead.entity, lead.evidenceId, owner, id).changes === 1
  );
}
