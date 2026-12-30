import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { GONE, ITEM, refreshItems, visibleSql } from "./atlasItems";
import type { Share } from "./atlasItems";
import { trimLink } from "./atlasLinks";
import { opinionSql, VERDICTS } from "./atlasStatements";
import type { OpinionFilter } from "./atlasStatements";

type Connection = Pick<Database.Database, "prepare" | "exec">;

export const ATLAS_KINDS = [
  "service",
  "tool",
  "server",
  "bookmark",
  "link",
  "note",
  "file",
  "project",
  "reference",
  "task",
  "media",
  "account",
  "person",
  "other",
] as const;
export type AtlasKind = (typeof ATLAS_KINDS)[number];
export type AtlasStatus = "raw" | "indexed" | "edited" | "local" | "failed";

const KIND_SET = new Set<string>(ATLAS_KINDS);
// Also runs on JSON, where a line break is an escaped "n" right before the word.
const CREDENTIAL_RE =
  /(?:-----BEGIN [\w ]*PRIVATE KEY|(?:\b|\\[nrt])(?:(?:password|api[_-]?key|access_token|token|secret|signature)\s*[:=]|Bearer\s+\S+|(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,})|https?:\/\/[^/\s]+:[^/\s]+@)/i;

export interface Capture {
  requestId: string;
  text: string;
  why?: string;
  source?: string;
  externalId?: string;
  account?: string;
}

export interface StructureInput {
  kind?: string;
  title?: string;
  summary?: string;
  tags?: string[];
  keywords?: string | string[];
  facts?: Record<string, string>;
  status?: AtlasStatus;
  aiModel?: string | null;
}

export interface ReceiptEntry {
  evidenceId: number;
  entity: string;
  title: string;
  url: string | null;
  body: string;
}

export interface AtlasRecord {
  id: string;
  evidenceId: number | null;
  title: string;
  url: string | null;
  text: string;
  source: string;
  createdAt: string;
  why: string | null;
  receiptId: string | null;
  observations: number;
  kind: AtlasKind;
  summary: string;
  tags: string[];
  facts: Record<string, string>;
  keywords: string;
  status: AtlasStatus;
  aiModel: string | null;
}

export interface DatabaseQuery {
  q?: string;
  kinds?: string[];
  tags?: string[];
  sources?: string[];
  factKey?: string;
  factValue?: string;
  status?: AtlasStatus | "";
  after?: string;
  before?: string;
  sort?: "relevance" | "newest" | "oldest" | "title" | "observations";
  includeBookmarks?: boolean;
  limit?: number;
  offset?: number;
  /** Leaves out what the owner doesn't share with whoever is asking. */
  share?: Share;
  /** Only what the owner thinks this of. */
  opinions?: OpinionFilter[];
}

export interface FacetCount {
  name: string;
  count: number;
}

export interface DatabaseCatalog {
  totalAtlas: number;
  totalBookmarks: number;
  totalRecords: number;
  indexedCount: number;
  rawCount: number;
  kinds: FacetCount[];
  tags: FacetCount[];
  sources: FacetCount[];
  factKeys: FacetCount[];
}

export class CaptureError extends Error {}

function digest(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function canonical(raw: string) {
  const url = new URL(raw);
  if (url.username || url.password)
    throw new CaptureError("Remove URL credentials before saving.");
  const params = url.search
    .slice(1)
    .split("&")
    .filter((part) => !/^(utm_[a-z]+|gclid|fbclid)=/i.test(part));
  url.search = params.join("&");
  return url.href;
}

export function normalizeKind(raw?: string | null, hasUrl = false): AtlasKind {
  const cleaned = raw?.trim().toLowerCase() ?? "";
  if (KIND_SET.has(cleaned)) return cleaned as AtlasKind;
  return hasUrl ? "link" : "note";
}

export function normalizeTag(raw: string) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9._+-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function normalizeFactKey(raw: string) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._ -]+/g, "")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

function sanitizeTags(raw?: string[]) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = normalizeTag(item);
    if (tag && !CREDENTIAL_RE.test(tag)) seen.add(tag);
    if (seen.size >= 12) break;
  }
  return [...seen];
}

function sanitizeFacts(raw?: Record<string, string>) {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") continue;
    const key = normalizeFactKey(k);
    const value = v.trim().replace(/\s+/g, " ").slice(0, 200);
    if (!key || !value) continue;
    if (CREDENTIAL_RE.test(key + ": " + value)) continue;
    out[key] = value;
    if (Object.keys(out).length >= 16) break;
  }
  return out;
}

function sanitizeKeywords(raw?: string | string[]) {
  const joined = Array.isArray(raw) ? raw.join(" ") : (raw ?? "");
  const terms = [
    ...new Set(joined.toLowerCase().match(/[\p{L}\p{N}._-]{2,40}/gu) ?? []),
  ];
  return terms
    .filter((term) => !CREDENTIAL_RE.test(term))
    .slice(0, 24)
    .join(" ")
    .slice(0, 400);
}

function extract(owner: string, input: Capture) {
  if (
    !input.text.trim() ||
    input.text.length > 32000 ||
    CREDENTIAL_RE.test(JSON.stringify(input))
  ) {
    throw new CaptureError(
      "Use nonempty text under 32,000 characters without credentials.",
    );
  }
  const tasks: string[] = [];
  const entries = new Map<
    string,
    { title: string; url: string | null; body: string }
  >();
  const notes: string[] = [];
  for (const line of input.text.split(/\r?\n/)) {
    if (/^\s*(todo:|remind me\b|\[ \])/i.test(line)) {
      tasks.push(line.trim());
      continue;
    }
    // In [text](link) the text can be a link too, so stop between them.
    const links = line.match(/https?:\/\/(?:(?!\]\()[^\s<>"`])+/gi) ?? [];
    if (!links.length) {
      notes.push(line);
      continue;
    }
    for (const raw of links) {
      const url = trimLink(raw);
      let key: string;
      try {
        key = canonical(url);
      } catch {
        throw new CaptureError("Invalid URL or embedded credentials.");
      }
      const entity = digest([owner, "link", key, input.account ?? null]);
      const title =
        line
          .replace(/\[([^\]]+)\]\(https?:\/\/[^\s]+\)/gi, "$1")
          .replace(/https?:\/\/\S+/gi, "")
          .trim()
          .slice(0, 120) || new URL(url).hostname;
      entries.set(entity, { title, url, body: line });
    }
  }
  if (!entries.size) {
    const title = notes.join("\n").trim().split("\n")[0] || tasks[0];
    entries.set(
      digest([
        owner,
        "note",
        input.source,
        input.externalId ?? input.requestId,
        input.account,
      ]),
      { title: title.slice(0, 120), url: null, body: input.text },
    );
  } else if (notes.join("").trim()) {
    for (const entry of entries.values()) entry.body += `\n${notes.join("\n")}`;
  }
  if (entries.size > 64)
    throw new CaptureError(
      "Split this capture into groups of at most 64 links.",
    );
  return { entries, tasks };
}

export function* exportCaptures(db: Connection, owner: string) {
  const statement =
    db.prepare(`SELECT rowid AS cursor,requestId,raw AS text,why,source,externalId,account,createdAt
    FROM atlasReceipts WHERE owner=? AND rowid>? AND rowid<=? ORDER BY rowid LIMIT 100`);
  const { end } = db
    .prepare("SELECT coalesce(max(rowid),0) AS end FROM atlasReceipts")
    .get() as { end: number };
  let cursor = 0;
  while (cursor < end) {
    const rows = statement.all(owner, cursor, end) as (Capture & {
      cursor: number;
      createdAt: string;
    })[];
    if (!rows.length) return;
    for (const { cursor: next, ...record } of rows) {
      cursor = next;
      yield (
        JSON.stringify(record, (_key, value) =>
          value === null ? undefined : value,
        ) + "\n"
      );
    }
  }
}

export function capture(
  db: Connection,
  owner: string,
  input: Capture,
  createdAt = new Date().toISOString(),
) {
  const { entries, tasks } = extract(owner, input);
  const source = input.source ?? "Manual";
  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = db
      .prepare("SELECT * FROM atlasReceipts WHERE owner=? AND requestId=?")
      .get(owner, input.requestId) as
      | {
          id: string;
          raw: string;
          why: string | null;
          source: string;
          externalId: string | null;
          account: string | null;
        }
      | undefined;
    if (
      previous &&
      (previous.raw !== input.text ||
        previous.why !== (input.why ?? null) ||
        previous.source !== source ||
        previous.account !== (input.account ?? null) ||
        previous.externalId !== (input.externalId ?? null))
    )
      throw new CaptureError("Request ID already used for another capture.");
    const receiptId = previous?.id ?? randomUUID();
    if (!previous) {
      db.prepare("INSERT INTO atlasReceipts VALUES (?,?,?,?,?,?,?,?,?,?)").run(
        receiptId,
        owner,
        input.requestId,
        input.text,
        input.why ?? null,
        source,
        input.externalId ?? null,
        input.account ?? null,
        JSON.stringify(tasks),
        createdAt,
      );
      const insert = db.prepare(
        "INSERT INTO atlasEvidence(owner,receipt,entity,title,url,body) VALUES (?,?,?,?,?,?)",
      );
      for (const [entity, entry] of entries)
        insert.run(
          owner,
          receiptId,
          entity,
          entry.title,
          entry.url,
          entry.body,
        );
    }
    db.exec("COMMIT");
    refreshItems(db, owner);
    return { receiptId, tasks, count: entries.size };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

interface SyncedCopy extends ReceiptEntry {
  receipt: string;
  record: (StructureInput & { status: AtlasStatus }) | null;
}

function syncedCopies(db: Connection, owner: string, receipt: string) {
  const rows = db
    .prepare(
      `SELECT e.receipt,e.evidenceId,e.entity,e.title,e.url,e.body,rec.kind,
        rec.title recordTitle,rec.summary,rec.tagsJson,rec.factsJson,
        rec.keywords,rec.status,rec.aiModel
       FROM atlasEvidence e
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE e.owner=? AND e.receipt=? ORDER BY e.evidenceId`,
    )
    .all(owner, receipt) as (ReceiptEntry & {
    receipt: string;
    kind: string;
    recordTitle: string;
    summary: string;
    tagsJson: string;
    factsJson: string;
    keywords: string;
    status: AtlasStatus | null;
    aiModel: string | null;
  })[];
  return rows.map((row): SyncedCopy => ({
    receipt: row.receipt,
    evidenceId: row.evidenceId,
    entity: row.entity,
    title: row.title,
    url: row.url,
    body: row.body,
    record: row.status && {
      kind: row.kind,
      title: row.recordTitle,
      summary: row.summary,
      tags: JSON.parse(row.tagsJson) as string[],
      facts: JSON.parse(row.factsJson) as Record<string, string>,
      keywords: row.keywords,
      status: row.status,
      aiModel: row.aiModel,
    },
  }));
}

/**
 * Notes that a connected service stopped reporting an item, so it no longer
 * reads as if it's still running. syncCapture() takes the note away again when
 * the item is back.
 */
export function markMissing(
  db: Connection,
  owner: string,
  source: string,
  externalId: string,
  now = new Date().toISOString(),
) {
  const note = `Not found since ${now.slice(0, 10)}`;
  const copies = db
    .prepare(
      "SELECT id,raw FROM atlasReceipts WHERE owner=? AND source=? AND externalId=?",
    )
    .all(owner, source, externalId) as { id: string; raw: string }[];
  const present = copies.filter((copy) => !GONE.test(copy.raw));
  if (!present.length) return false;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const { id, raw } of present) {
      db.prepare("UPDATE atlasReceipts SET raw=? WHERE owner=? AND id=?").run(
        `${raw}\n${note}`,
        owner,
        id,
      );
      for (const { evidenceId, title, url, body, record } of syncedCopies(
        db,
        owner,
        id,
      )) {
        db.prepare(
          "UPDATE atlasEvidence SET body=? WHERE evidenceId=? AND owner=?",
        ).run(`${body}\n${note}`, evidenceId, owner);
        if (record)
          writeStructureTx(
            db,
            owner,
            evidenceId,
            title,
            !!url,
            {
              ...record,
              // First, so the limit on facts can't drop it.
              facts: Object.assign({ status: "" }, record.facts, {
                status: note.toLowerCase(),
              }),
            },
            now,
          );
      }
    }
    db.exec("COMMIT");
    refreshItems(db, owner);
    return true;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Takes back what markMissing() wrote about an item. */
function withoutMissing(facts: Record<string, string> = {}) {
  const { status, ...rest } = facts;
  return status?.startsWith("not found since") ? rest : facts;
}

/**
 * Saves the current state of an item from a connected service. Unlike
 * capture(), a change updates the copy that's already there. Older copies of
 * the item, and those under one of its former ids, are folded into it.
 *
 * The owner's edits and notes always survive. What the AI wrote stays too, but
 * is queued for a refresh when the service says something new.
 */
export function syncCapture(
  db: Connection,
  owner: string,
  input: Capture & { source: string; externalId: string },
  formerIds: string[] = [],
  now = new Date().toISOString(),
): "added" | "updated" | "unchanged" {
  const ids = [input.externalId, ...formerIds];
  const copies = db
    .prepare(
      `SELECT id,externalId,raw,why,createdAt FROM atlasReceipts
       WHERE owner=? AND source=? AND externalId IN (${ids.map(() => "?").join(",")})
       ORDER BY createdAt DESC, rowid DESC`,
    )
    .all(owner, input.source, ...ids) as {
    id: string;
    externalId: string;
    raw: string;
    why: string | null;
    createdAt: string;
  }[];
  if (!copies.length) {
    capture(db, owner, input, now);
    return "added";
  }
  const [kept, ...older] = copies;
  if (
    !older.length &&
    kept.raw === input.text &&
    kept.externalId === input.externalId
  )
    return "unchanged";

  const { entries, tasks } = extract(owner, input);
  const known = new Set(kept.raw.split("\n"));
  const hasNews =
    GONE.test(kept.raw) ||
    input.text.split("\n").some((line) => !known.has(line));

  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = copies.map((copy) => syncedCopies(db, owner, copy.id));
    // What the owner said about an older copy, and its project, stay.
    for (const [old] of previous.slice(1))
      if (old && previous[0].length) {
        db.prepare(
          "UPDATE atlasStatements SET evidenceId=?,entity=? WHERE evidenceId=? AND owner=?",
        ).run(
          previous[0][0].evidenceId,
          previous[0][0].entity,
          old.evidenceId,
          owner,
        );
        db.prepare(
          `UPDATE atlasMembers SET (projectId,reason,confirmed)=(
             SELECT projectId,reason,confirmed FROM atlasMembers WHERE evidenceId=?)
           WHERE evidenceId=? AND projectId IS NULL`,
        ).run(old.evidenceId, previous[0][0].evidenceId);
      }
    for (const copy of older)
      db.prepare("DELETE FROM atlasReceipts WHERE owner=? AND id=?").run(
        owner,
        copy.id,
      );
    db.prepare(
      `UPDATE atlasReceipts SET requestId=?,raw=?,why=?,externalId=?,tasks=?,createdAt=?
       WHERE owner=? AND id=?`,
    ).run(
      input.requestId,
      input.text,
      copies.find((copy) => copy.why)?.why ?? null,
      input.externalId,
      JSON.stringify(tasks),
      copies[copies.length - 1].createdAt,
      owner,
      kept.id,
    );

    const current = previous[0];
    const [primary] = entries.keys();
    // An item keeps its record when its own address changes.
    const moved =
      current.length &&
      !entries.has(current[0].entity) &&
      !current.some((copy) => copy.entity === primary)
        ? current[0]
        : undefined;
    for (const copy of current)
      if (!entries.has(copy.entity) && copy !== moved)
        db.prepare(
          "DELETE FROM atlasEvidence WHERE evidenceId=? AND owner=?",
        ).run(copy.evidenceId, owner);

    for (const [entity, entry] of entries) {
      const own =
        current.find((copy) => copy.entity === entity) ??
        (entity === primary ? moved : undefined);
      const records = previous
        .flatMap(
          (copy) =>
            copy.find((item) => item.entity === entity) ??
            (entity === primary && copy.length ? copy[0] : []),
        )
        .flatMap((copy) => copy.record ?? []);
      const record =
        records.find((item) => item.status === "edited") ??
        own?.record ??
        records[0];
      let evidenceId = own?.evidenceId;
      if (evidenceId)
        db.prepare(
          "UPDATE atlasEvidence SET entity=?,title=?,url=?,body=? WHERE evidenceId=? AND owner=?",
        ).run(entity, entry.title, entry.url, entry.body, evidenceId, owner);
      else
        evidenceId = Number(
          db
            .prepare(
              "INSERT INTO atlasEvidence(owner,receipt,entity,title,url,body) VALUES (?,?,?,?,?,?)",
            )
            .run(owner, kept.id, entity, entry.title, entry.url, entry.body)
            .lastInsertRowid,
        );
      if (record)
        writeStructureTx(
          db,
          owner,
          evidenceId,
          entry.title,
          !!entry.url,
          {
            ...record,
            facts: withoutMissing(record.facts),
            status:
              hasNews && ["indexed", "failed"].includes(record.status)
                ? "raw"
                : record.status,
          },
          now,
        );
    }
    db.exec("COMMIT");
    refreshItems(db, owner);
    return kept.raw === input.text ? "unchanged" : "updated";
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function receiptEntries(
  db: Connection,
  owner: string,
  receiptId: string,
) {
  const receipt = db
    .prepare(
      "SELECT id,raw,why,source,tasks,createdAt FROM atlasReceipts WHERE owner=? AND id=?",
    )
    .get(owner, receiptId) as
    | {
        id: string;
        raw: string;
        why: string | null;
        source: string;
        tasks: string;
        createdAt: string;
      }
    | undefined;
  if (!receipt) return null;
  const entries = db
    .prepare(
      "SELECT evidenceId,entity,title,url,body FROM atlasEvidence WHERE owner=? AND receipt=? ORDER BY evidenceId ASC",
    )
    .all(owner, receiptId) as ReceiptEntry[];
  return {
    receipt: {
      ...receipt,
      tasks: JSON.parse(receipt.tasks) as string[],
    },
    entries,
  };
}

export interface TagRule {
  tag: string;
  /** The tag to use instead, itself to keep it, or null to leave it out. */
  becomes: string | null;
}

export function tagRules(db: Connection, owner: string) {
  return db
    .prepare("SELECT tag,becomes FROM atlasTagRules WHERE owner=? ORDER BY tag")
    .all(owner) as TagRule[];
}

/** Applies what the owner decided about tags to whatever is written. */
function ruledTags(
  db: Connection,
  owner: string,
  tags: string[],
  byHand: boolean,
) {
  const rules = new Map(
    tagRules(db, owner).map(({ tag, becomes }) => [tag, becomes]),
  );
  return [
    ...new Set(
      tags.flatMap((tag) => {
        const becomes = rules.get(tag);
        // A tag the owner types is one they want.
        return becomes === null && !byHand ? [] : (becomes ?? tag);
      }),
    ),
  ];
}

/** Remembers a decision about a tag, and applies it to what's saved. */
export function setTagRule(
  db: Connection,
  owner: string,
  rawTag: string,
  becomes: string | null | undefined,
) {
  const tag = normalizeTag(rawTag);
  const target = becomes && normalizeTag(becomes);
  if (!tag || target === "") return 0;
  if (target === undefined) {
    db.prepare("DELETE FROM atlasTagRules WHERE owner=? AND tag=?").run(
      owner,
      tag,
    );
    return 0;
  }
  // Following one rule has to be enough.
  if (target && target !== tag) {
    db.prepare(
      "UPDATE atlasTagRules SET becomes=? WHERE owner=? AND becomes=?",
    ).run(target, owner, tag);
    db.prepare(
      "DELETE FROM atlasTagRules WHERE owner=? AND tag=? AND becomes IS NOT tag",
    ).run(owner, target);
  }
  db.prepare(
    `INSERT INTO atlasTagRules(owner,tag,becomes) VALUES (?,?,?)
     ON CONFLICT(owner,tag) DO UPDATE SET becomes=excluded.becomes`,
  ).run(owner, tag, target);
  return target === tag ? 0 : renameTags(db, owner, { [tag]: target });
}

function writeStructureTx(
  db: Connection,
  owner: string,
  evidenceId: number,
  fallbackTitle: string,
  hasUrl: boolean,
  input: StructureInput,
  now: string,
) {
  const kind = normalizeKind(input.kind, hasUrl);
  const title =
    (input.title?.trim().replace(/\s+/g, " ").slice(0, 160) || fallbackTitle) ??
    "Note";
  const summary = (input.summary ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 600);
  const safeSummary = CREDENTIAL_RE.test(summary) ? "" : summary;
  const tags = ruledTags(
    db,
    owner,
    sanitizeTags(input.tags),
    input.status === "edited",
  );
  const facts = sanitizeFacts(input.facts);
  const keywords = sanitizeKeywords(input.keywords);
  const status: AtlasStatus = input.status ?? "indexed";
  const aiModel = input.aiModel ? input.aiModel.slice(0, 160) : null;
  const tagsText = tags.join(" ");
  const factsText = Object.entries(facts)
    .map(([k, v]) => `${k} ${v}`)
    .join(" ");

  db.prepare("DELETE FROM atlasTags WHERE evidenceId=? AND owner=?").run(
    evidenceId,
    owner,
  );
  const insertTag = db.prepare(
    "INSERT OR IGNORE INTO atlasTags(evidenceId,owner,tag) VALUES (?,?,?)",
  );
  for (const tag of tags) insertTag.run(evidenceId, owner, tag);

  db.prepare("DELETE FROM atlasFacts WHERE evidenceId=? AND owner=?").run(
    evidenceId,
    owner,
  );
  const insertFact = db.prepare(
    "INSERT OR REPLACE INTO atlasFacts(evidenceId,owner,factKey,factValue) VALUES (?,?,?,?)",
  );
  for (const [k, v] of Object.entries(facts))
    insertFact.run(evidenceId, owner, k, v);

  db.prepare(
    `INSERT INTO atlasRecords(
      evidenceId,owner,kind,title,summary,keywords,tagsJson,tagsText,factsJson,factsText,status,aiModel,updatedAt
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(evidenceId) DO UPDATE SET
      kind=excluded.kind,
      title=excluded.title,
      summary=excluded.summary,
      keywords=excluded.keywords,
      tagsJson=excluded.tagsJson,
      tagsText=excluded.tagsText,
      factsJson=excluded.factsJson,
      factsText=excluded.factsText,
      status=excluded.status,
      aiModel=excluded.aiModel,
      updatedAt=excluded.updatedAt
    WHERE atlasRecords.owner=excluded.owner`,
  ).run(
    evidenceId,
    owner,
    kind,
    title,
    safeSummary,
    keywords,
    JSON.stringify(tags),
    tagsText,
    JSON.stringify(facts),
    factsText,
    status,
    aiModel,
    now,
  );
}

export function saveStructure(
  db: Connection,
  owner: string,
  evidenceId: number,
  input: StructureInput,
  now = new Date().toISOString(),
) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare(
        "SELECT evidenceId,title,url FROM atlasEvidence WHERE evidenceId=? AND owner=?",
      )
      .get(evidenceId, owner) as
      | { evidenceId: number; title: string; url: string | null }
      | undefined;
    if (!existing) {
      db.exec("ROLLBACK");
      return null;
    }
    writeStructureTx(
      db,
      owner,
      existing.evidenceId,
      existing.title,
      !!existing.url,
      input,
      now,
    );
    db.exec("COMMIT");
    refreshItems(db, owner);
    return getEvidenceById(db, owner, evidenceId);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function splitNoteReceipt(
  db: Connection,
  owner: string,
  receiptId: string,
  items: (StructureInput & { body?: string })[],
  aiModel: string | null,
  extraTasks: string[] = [],
  now = new Date().toISOString(),
) {
  if (!items.length || items.length > 8) return [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const receipt = db
      .prepare("SELECT id,raw,tasks FROM atlasReceipts WHERE owner=? AND id=?")
      .get(owner, receiptId) as
      | { id: string; raw: string; tasks: string }
      | undefined;
    if (!receipt) {
      db.exec("ROLLBACK");
      return [];
    }
    const existing = db
      .prepare(
        "SELECT evidenceId,entity,title,url,body FROM atlasEvidence WHERE owner=? AND receipt=? ORDER BY evidenceId ASC",
      )
      .all(owner, receiptId) as ReceiptEntry[];
    if (existing.length !== 1 || existing[0].url !== null) {
      db.exec("ROLLBACK");
      return [];
    }
    const ids: number[] = [];
    const first = items[0];
    const firstBody = first.body?.trim().slice(0, 4000) || existing[0].body;
    const firstTitle = first.title?.trim().slice(0, 160) || existing[0].title;
    db.prepare(
      "UPDATE atlasEvidence SET title=?, body=? WHERE evidenceId=? AND owner=?",
    ).run(firstTitle, firstBody, existing[0].evidenceId, owner);
    writeStructureTx(
      db,
      owner,
      existing[0].evidenceId,
      firstTitle,
      false,
      { ...first, status: "indexed", aiModel },
      now,
    );
    ids.push(existing[0].evidenceId);

    const insertEv = db.prepare(
      "INSERT INTO atlasEvidence(owner,receipt,entity,title,url,body) VALUES (?,?,?,?,NULL,?)",
    );
    for (let i = 1; i < items.length; i++) {
      const item = items[i];
      const title =
        item.title?.trim().slice(0, 160) ||
        item.summary?.trim().slice(0, 120) ||
        `Item ${i + 1}`;
      const body =
        item.body?.trim().slice(0, 4000) || item.summary?.trim() || receipt.raw;
      const entity = digest([owner, "note-item", receiptId, i]);
      const inserted = insertEv.run(owner, receiptId, entity, title, body);
      const evidenceId = Number(inserted.lastInsertRowid);
      writeStructureTx(
        db,
        owner,
        evidenceId,
        title,
        false,
        { ...item, status: "indexed", aiModel },
        now,
      );
      ids.push(evidenceId);
    }

    if (extraTasks.length) {
      const existingTasks = JSON.parse(receipt.tasks) as string[];
      const merged = mergeTasks(existingTasks, extraTasks);
      db.prepare("UPDATE atlasReceipts SET tasks=? WHERE owner=? AND id=?").run(
        JSON.stringify(merged),
        owner,
        receiptId,
      );
    }
    db.exec("COMMIT");
    refreshItems(db, owner);
    return ids
      .map((id) => getEvidenceById(db, owner, id))
      .filter((row): row is AtlasRecord => !!row);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function mergeTasks(existing: string[], extra: string[]) {
  const seen = new Set(existing.map((t) => t.trim().toLowerCase()));
  const out = [...existing];
  for (const task of extra) {
    const cleaned = task.trim().replace(/\s+/g, " ").slice(0, 240);
    if (!cleaned || CREDENTIAL_RE.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
    if (out.length >= 16) break;
  }
  return out;
}

export function updateReceiptTasks(
  db: Connection,
  owner: string,
  receiptId: string,
  extraTasks: string[],
) {
  if (!extraTasks.length) return [];
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare("SELECT tasks FROM atlasReceipts WHERE owner=? AND id=?")
      .get(owner, receiptId) as { tasks: string } | undefined;
    if (!row) {
      db.exec("ROLLBACK");
      return [];
    }
    const merged = mergeTasks(JSON.parse(row.tasks) as string[], extraTasks);
    db.prepare("UPDATE atlasReceipts SET tasks=? WHERE owner=? AND id=?").run(
      JSON.stringify(merged),
      owner,
      receiptId,
    );
    db.exec("COMMIT");
    return merged;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function unindexedEvidence(
  db: Connection,
  owner: string,
  limit = 8,
  includeFailed = true,
) {
  const capped = Math.max(1, Math.min(25, Math.round(limit)));
  const statuses = includeFailed ? "('raw','failed')" : "('raw')";
  return db
    .prepare(
      `SELECT e.evidenceId,e.receipt receiptId,e.entity,e.title,e.url,e.body,
        r.raw,r.why,r.source,r.createdAt
       FROM atlasEvidence e
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE e.owner=? AND (rec.evidenceId IS NULL OR rec.status IN ${statuses})
       ORDER BY r.createdAt DESC, e.evidenceId DESC
       LIMIT ?`,
    )
    .all(owner, capped) as {
    evidenceId: number;
    receiptId: string;
    entity: string;
    title: string;
    url: string | null;
    body: string;
    raw: string;
    why: string | null;
    source: string;
    createdAt: string;
  }[];
}

export function undo(db: Connection, owner: string, id: string) {
  return (
    db
      .prepare("DELETE FROM atlasReceipts WHERE owner=? AND id=?")
      .run(owner, id).changes === 1
  );
}

interface RawAtlasRow {
  id: string;
  evidenceId: number | null;
  title: string;
  url: string | null;
  text: string;
  source: string;
  createdAt: string;
  why: string | null;
  receiptId: string | null;
  observations: number;
  kind: string;
  summary: string;
  tagsJson: string;
  factsJson: string;
  keywords: string;
  status: string;
  aiModel: string | null;
}

function hydrateRow(row: RawAtlasRow): AtlasRecord {
  let tags: string[] = [];
  let facts: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.tagsJson || "[]");
    if (Array.isArray(parsed))
      tags = parsed.filter((t) => typeof t === "string");
  } catch {
    tags = [];
  }
  try {
    const parsed = JSON.parse(row.factsJson || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      facts = parsed as Record<string, string>;
  } catch {
    facts = {};
  }
  const url = row.url && /^https?:\/\//i.test(row.url) ? row.url : null;
  return {
    id: row.id,
    evidenceId: row.evidenceId,
    title: row.title,
    url,
    text: row.text,
    source: row.source,
    createdAt: row.createdAt,
    why: row.why,
    receiptId: row.receiptId,
    observations: row.observations,
    kind: normalizeKind(row.kind, !!url),
    summary: row.summary || "",
    tags,
    facts,
    keywords: row.keywords || "",
    status: (row.status as AtlasStatus) || "raw",
    aiModel: row.aiModel ?? null,
  };
}

/** How many copies the item of `evidence` and `m` has. */
const COPIES = `CASE WHEN m.projectId IS NULL
  THEN (SELECT count(*) FROM atlasEvidence other WHERE other.owner=evidence.owner AND other.entity=evidence.entity)
  ELSE (SELECT count(*) FROM atlasMembers other WHERE other.projectId=m.projectId) END`;

export function getEvidenceById(
  db: Connection,
  owner: string,
  evidenceId: number,
) {
  const row = db
    .prepare(
      `SELECT coalesce(m.projectId,evidence.entity) id,evidence.evidenceId,
        coalesce(rec.title,evidence.title) title,
        evidence.url,evidence.body text,
        receipt.source,receipt.createdAt,receipt.why,receipt.id receiptId,
        ${COPIES} observations,
        coalesce(rec.kind, CASE WHEN evidence.url IS NOT NULL THEN 'link' ELSE 'note' END) kind,
        coalesce(rec.summary,'') summary,
        coalesce(rec.tagsJson,'[]') tagsJson,
        coalesce(rec.factsJson,'{}') factsJson,
        coalesce(rec.keywords,'') keywords,
        coalesce(rec.status,'raw') status,
        rec.aiModel
       FROM atlasEvidence evidence
       JOIN atlasMembers m ON m.evidenceId=evidence.evidenceId
       JOIN atlasReceipts receipt ON receipt.id=evidence.receipt AND receipt.owner=evidence.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=evidence.evidenceId AND rec.owner=evidence.owner
       WHERE evidence.owner=? AND evidence.evidenceId=?`,
    )
    .get(owner, evidenceId) as RawAtlasRow | undefined;
  return row ? hydrateRow(row) : null;
}

export function databaseCatalog(
  db: Connection,
  owner: string,
  includeBookmarks = true,
): DatabaseCatalog {
  const atlasTotals = db
    .prepare(
      `SELECT
        count(*) totalEvidence,
        count(DISTINCT ${ITEM}) totalEntities
       FROM atlasEvidence e JOIN atlasMembers m ON m.evidenceId=e.evidenceId WHERE e.owner=?`,
    )
    .get(owner) as { totalEvidence: number; totalEntities: number };

  const statusCounts = db
    .prepare(
      `SELECT
        sum(CASE WHEN status IN ('indexed','edited') THEN 1 ELSE 0 END) indexedCount,
        sum(CASE WHEN status IN ('indexed','edited','local') THEN 1 ELSE 0 END) handledCount
       FROM atlasRecords WHERE owner=?`,
    )
    .get(owner) as { indexedCount: number | null; handledCount: number | null };

  const indexedCount = statusCounts.indexedCount ?? 0;
  const rawCount = Math.max(
    0,
    atlasTotals.totalEvidence - (statusCounts.handledCount ?? 0),
  );

  const kindMap = new Map<string, number>();
  const atlasKinds = db
    .prepare(
      `SELECT coalesce(rec.kind, CASE WHEN e.url IS NOT NULL THEN 'link' ELSE 'note' END) name,
        count(DISTINCT ${ITEM}) count
       FROM atlasEvidence e
       JOIN atlasMembers m ON m.evidenceId=e.evidenceId
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE e.owner=?
       GROUP BY name`,
    )
    .all(owner) as FacetCount[];
  for (const row of atlasKinds)
    kindMap.set(row.name, (kindMap.get(row.name) ?? 0) + row.count);

  const tagMap = new Map<string, number>();
  const atlasTags = db
    .prepare(
      `SELECT tag name, count(*) count
       FROM atlasTags WHERE owner=?
       GROUP BY tag ORDER BY count DESC, tag ASC LIMIT 50`,
    )
    .all(owner) as FacetCount[];
  for (const row of atlasTags)
    tagMap.set(row.name, (tagMap.get(row.name) ?? 0) + row.count);

  const sourceMap = new Map<string, number>();
  const atlasSources = db
    .prepare(
      `SELECT r.source name, count(DISTINCT ${ITEM}) count
       FROM atlasEvidence e
       JOIN atlasMembers m ON m.evidenceId=e.evidenceId
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       WHERE e.owner=?
       GROUP BY r.source`,
    )
    .all(owner) as FacetCount[];
  for (const row of atlasSources)
    sourceMap.set(row.name, (sourceMap.get(row.name) ?? 0) + row.count);

  const factKeys = db
    .prepare(
      `SELECT factKey name, count(*) count
       FROM atlasFacts WHERE owner=?
       GROUP BY factKey ORDER BY count DESC, factKey ASC LIMIT 30`,
    )
    .all(owner) as FacetCount[];

  let totalBookmarks = 0;
  if (includeBookmarks) {
    const bm = db
      .prepare(
        `SELECT count(*) count FROM bookmarks b
         WHERE b.userId=? AND NOT EXISTS (
           SELECT 1 FROM atlasReceipts r
           WHERE r.owner=b.userId AND r.externalId='karakeep:'||b.id
         )`,
      )
      .get(owner) as { count: number };
    totalBookmarks = bm.count;
    if (totalBookmarks > 0) {
      kindMap.set("bookmark", (kindMap.get("bookmark") ?? 0) + totalBookmarks);
      const bmSources = db
        .prepare(
          `SELECT coalesce(source,'Bookmark') name, count(*) count
           FROM bookmarks b
           WHERE b.userId=? AND NOT EXISTS (
             SELECT 1 FROM atlasReceipts r
             WHERE r.owner=b.userId AND r.externalId='karakeep:'||b.id
           )
           GROUP BY name`,
        )
        .all(owner) as FacetCount[];
      for (const row of bmSources)
        sourceMap.set(row.name, (sourceMap.get(row.name) ?? 0) + row.count);
      const bmTags = db
        .prepare(
          `SELECT lower(tag.name) name, count(*) count
           FROM tagsOnBookmarks attached
           JOIN bookmarkTags tag ON tag.id=attached.tagId
           JOIN bookmarks b ON b.id=attached.bookmarkId
           WHERE b.userId=? AND tag.userId=? AND NOT EXISTS (
             SELECT 1 FROM atlasReceipts r
             WHERE r.owner=b.userId AND r.externalId='karakeep:'||b.id
           )
           GROUP BY lower(tag.name) ORDER BY count DESC LIMIT 40`,
        )
        .all(owner, owner) as FacetCount[];
      for (const row of bmTags) {
        const normalized = normalizeTag(row.name);
        if (normalized)
          tagMap.set(normalized, (tagMap.get(normalized) ?? 0) + row.count);
      }
    }
  }

  const sortFacets = (map: Map<string, number>, max: number) =>
    [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, max);

  return {
    totalAtlas: atlasTotals.totalEntities,
    totalBookmarks,
    totalRecords: atlasTotals.totalEntities + totalBookmarks,
    indexedCount,
    rawCount,
    kinds: sortFacets(kindMap, 20),
    tags: sortFacets(tagMap, 40),
    sources: sortFacets(sourceMap, 30),
    factKeys,
  };
}

const stop = new Set(
  "what when where was the that thing i my to for it do a of and with me already have which is in on site website an are about can could did does you please show find get tell give recall remember search look up saved save bookmark bookmarks bookmarked links link tagged tags capture captures captured from were this those these there how who we our had has any some again use used using".split(
    " ",
  ),
);
const synonyms = [
  "cheap affordable inexpensive budget low",
  "credit prepaid balance dollar",
  "deployed hosted running",
  "containers container docker",
  "dj rekordbox",
  "ai inference llm",
];

/** Words match by their beginning, so without its ending a plural finds both. */
function singular(term: string) {
  if (term.length > 6 && term.endsWith("ies")) return term.slice(0, -3);
  if (/..(x|ch|sh|ss)es$/.test(term)) return term.slice(0, -2);
  return /...[^s]s$/.test(term) ? term.slice(0, -1) : term;
}

export function queryDatabase(
  db: Connection,
  owner: string,
  input: DatabaseQuery = {},
) {
  const query = (input.q ?? "").trim();
  const includeBookmarks = input.includeBookmarks ?? true;
  const limit = Math.max(1, Math.min(100, Math.round(input.limit ?? 30)));
  const offset = Math.max(0, Math.round(input.offset ?? 0));
  const kinds = (input.kinds ?? [])
    .map((k) => k.trim().toLowerCase())
    .filter((k) => KIND_SET.has(k));
  const tags = (input.tags ?? []).map(normalizeTag).filter(Boolean);
  const sources = (input.sources ?? []).map((s) => s.trim()).filter(Boolean);
  const factKey = input.factKey ? normalizeFactKey(input.factKey) : "";
  const factValue = (input.factValue ?? "").trim().toLowerCase();
  const status = input.status || "";
  const after = (input.after ?? "").trim();
  const before = (input.before ?? "").trim();
  const sort = input.sort ?? "relevance";

  const tokens = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu))];
  const terms = tokens.filter((term) => !stop.has(term)).slice(0, 16);
  if (query && !terms.length) terms.push(...tokens.slice(0, 8));
  if (query && !terms.length) return { records: [], totalMatched: 0 };

  const expanded = terms.map(
    (term) =>
      synonyms.find((group) => group.split(" ").includes(term))?.split(" ") ?? [
        singular(term),
      ],
  );
  const search = expanded
    .flat()
    .map((term) => `"${term}"*`)
    .join(" OR ");
  const match = `tenant:"${Buffer.from(owner).toString("hex")}" AND {title summary tags keywords facts body why source kind}:(${search})`;

  const share = input.share ?? "all";
  const where: string[] = ["evidence.owner=?", visibleSql(share, "receipt")];
  const params: (string | number)[] = [owner];
  if (search) {
    where.push("atlasIndex MATCH ?");
    params.push(match);
  }
  if (kinds.length) {
    where.push(
      `coalesce(rec.kind, CASE WHEN evidence.url IS NOT NULL THEN 'link' ELSE 'note' END) IN (${kinds.map(() => "?").join(",")})`,
    );
    params.push(...kinds);
  }
  if (sources.length) {
    where.push(`receipt.source IN (${sources.map(() => "?").join(",")})`);
    params.push(...sources);
  }
  if (status) {
    where.push("coalesce(rec.status,'raw')=?");
    params.push(status);
  }
  if (after) {
    where.push("receipt.createdAt>=?");
    params.push(after);
  }
  if (before) {
    where.push("receipt.createdAt<=?");
    params.push(before);
  }
  if (tags.length) {
    where.push(
      `EXISTS (SELECT 1 FROM atlasTags t WHERE t.evidenceId=evidence.evidenceId AND t.owner=evidence.owner AND t.tag IN (${tags.map(() => "?").join(",")}))`,
    );
    params.push(...tags);
  }
  if (factKey) {
    where.push(
      `EXISTS (SELECT 1 FROM atlasFacts f WHERE f.evidenceId=evidence.evidenceId AND f.owner=evidence.owner AND f.factKey=?${factValue ? " AND lower(f.factValue) LIKE ?" : ""})`,
    );
    params.push(factKey);
    if (factValue) params.push(`%${factValue}%`);
  }

  const opinions = input.opinions ?? [];
  let verdicts = "";
  if (opinions.length) {
    verdicts = `WITH ${VERDICTS} `;
    where.push(opinionSql(opinions, "coalesce(m.projectId,evidence.entity)"));
  }

  const scanCap = Math.max(160, offset + limit + 60);
  const from = `FROM ${search ? "atlasIndex JOIN atlasEvidence evidence ON evidence.rowid=atlasIndex.rowid" : "atlasEvidence evidence"}
       JOIN atlasMembers m ON m.evidenceId=evidence.evidenceId
       JOIN atlasReceipts receipt ON receipt.id=evidence.receipt AND receipt.owner=evidence.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=evidence.evidenceId AND rec.owner=evidence.owner
       WHERE ${where.join(" AND ")}`;
  const newest = "receipt.createdAt DESC, evidence.rowid DESC";
  const order = search
    ? `rank, ${newest}`
    : {
        relevance: newest,
        newest,
        oldest: "receipt.createdAt, evidence.rowid",
        title: "title COLLATE NOCASE",
        observations: `observations DESC, ${newest}`,
      }[sort];
  const named = verdicts ? [{ owner }] : [];
  const atlasRows = db
    .prepare(
      `${verdicts}SELECT coalesce(m.projectId,evidence.entity) id,evidence.evidenceId,
        coalesce(rec.title,evidence.title) title,
        evidence.url,evidence.body text,
        receipt.source,receipt.createdAt,receipt.why,receipt.id receiptId,
        ${COPIES} observations,
        coalesce(rec.kind, CASE WHEN evidence.url IS NOT NULL THEN 'link' ELSE 'note' END) kind,
        coalesce(rec.summary,'') summary,
        coalesce(rec.tagsJson,'[]') tagsJson,
        coalesce(rec.factsJson,'{}') factsJson,
        coalesce(rec.keywords,'') keywords,
        coalesce(rec.status,'raw') status,
        rec.aiModel
       ${from}
       ORDER BY ${order}
       LIMIT ?`,
    )
    .all(...params, scanCap, ...named) as RawAtlasRow[];

  const literal = query.toLowerCase();
  const patterns = expanded.map(
    (group) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${group.join("|")})`, "u"),
  );
  function scoreText(body: string, structured = "") {
    if (!literal) return 0;
    const lower = body.toLowerCase();
    const structLower = structured.toLowerCase();
    let matches = 0;
    let structBoost = 0;
    for (const pattern of patterns) {
      if (pattern.test(lower)) matches++;
      if (structLower && pattern.test(structLower)) structBoost += 0.1;
    }
    if (!matches) return 0;
    const exact = lower.includes(literal) ? 100 : 0;
    return exact + matches + Math.min(0.5, structBoost);
  }

  const ranked = atlasRows.map((raw) => {
    const record = hydrateRow(raw);
    const factsFlat = Object.entries(record.facts)
      .map(([k, v]) => `${k} ${v}`)
      .join(" ");
    const structured = [
      record.title,
      record.summary,
      record.tags.join(" "),
      record.keywords,
      factsFlat,
      record.kind,
    ].join(" ");
    const full = [
      structured,
      record.text,
      record.why,
      record.url,
      record.source,
    ].join(" ");
    return {
      record,
      score: scoreText(full, structured),
    };
  });

  function compare(
    left: (typeof ranked)[number],
    right: (typeof ranked)[number],
  ) {
    if (sort === "newest")
      return right.record.createdAt.localeCompare(left.record.createdAt);
    if (sort === "oldest")
      return left.record.createdAt.localeCompare(right.record.createdAt);
    if (sort === "title")
      return left.record.title.localeCompare(right.record.title);
    if (sort === "observations")
      return (
        right.record.observations - left.record.observations ||
        right.record.createdAt.localeCompare(left.record.createdAt)
      );
    return (
      right.score - left.score ||
      right.record.createdAt.localeCompare(left.record.createdAt)
    );
  }

  const bookmarksAllowed =
    includeBookmarks &&
    share !== "manual" &&
    !factKey &&
    !status &&
    (!opinions.length || opinions.includes("none")) &&
    (!kinds.length || kinds.includes("bookmark"));

  if (bookmarksAllowed) {
    const bmWhere: string[] = [
      "bookmarks.userId=?",
      "NOT EXISTS (SELECT 1 FROM atlasReceipts r WHERE r.owner=bookmarks.userId AND r.externalId='karakeep:'||bookmarks.id)",
    ];
    const bmParams: string[] = [owner];
    if (sources.length) {
      bmWhere.push(
        `coalesce(bookmarks.source,'Bookmark') IN (${sources.map(() => "?").join(",")})`,
      );
      bmParams.push(...sources);
    }
    if (after) {
      bmWhere.push(
        "strftime('%Y-%m-%dT%H:%M:%SZ',bookmarks.lastSavedAt,'unixepoch')>=?",
      );
      bmParams.push(after);
    }
    if (before) {
      bmWhere.push(
        "strftime('%Y-%m-%dT%H:%M:%SZ',bookmarks.lastSavedAt,'unixepoch')<=?",
      );
      bmParams.push(before);
    }
    const needsFullScan = Boolean(literal || tags.length);
    const candidates = db
      .prepare(
        `SELECT bookmarks.id,
          coalesce(bookmarks.title,link.title,link.url,substr(note.text,1,100),'Bookmark') title,
          link.url,
          substr(coalesce(note.text,link.description,bookmarks.summary,''),1,4000) text,
          coalesce(bookmarks.source,'Bookmark') source,
          strftime('%Y-%m-%dT%H:%M:%SZ',bookmarks.lastSavedAt,'unixepoch') createdAt,
          bookmarks.note why,
          coalesce(bookmarks.summary,'') summary,
          (SELECT group_concat(tag.name,char(31)) FROM tagsOnBookmarks attached
           JOIN bookmarkTags tag ON tag.id=attached.tagId
           WHERE attached.bookmarkId=bookmarks.id AND tag.userId=bookmarks.userId) rawTags,
          ${
            literal
              ? `concat_ws(' ',bookmarks.title,link.title,link.url,note.text,bookmarks.note,
            link.description,bookmarks.summary,
            (SELECT group_concat(tag.name,' ') FROM tagsOnBookmarks attached
             JOIN bookmarkTags tag ON tag.id=attached.tagId
             WHERE attached.bookmarkId=bookmarks.id AND tag.userId=bookmarks.userId))`
              : "''"
          } searchable
         FROM bookmarks
         LEFT JOIN bookmarkLinks link ON link.id=bookmarks.id
         LEFT JOIN bookmarkTexts note ON note.id=bookmarks.id
         WHERE ${bmWhere.join(" AND ")}
         ORDER BY bookmarks.lastSavedAt DESC
         ${needsFullScan ? "" : `LIMIT ${Math.max(30, offset + limit)}`}`,
      )
      .iterate(...bmParams) as Iterable<{
      id: string;
      title: string;
      url: string | null;
      text: string;
      source: string;
      createdAt: string;
      why: string | null;
      summary: string;
      rawTags: string | null;
      searchable: string;
    }>;

    const bmCap = Math.max(30, offset + limit);
    const best: typeof ranked = [];
    for (const candidate of candidates) {
      const bmTags = candidate.rawTags
        ? candidate.rawTags.split("\x1f").map(normalizeTag).filter(Boolean)
        : [];
      if (tags.length && !tags.some((t) => bmTags.includes(t))) continue;
      const relevance = literal ? scoreText(candidate.searchable) : 0;
      if (literal && !relevance) continue;
      if (
        best.length === bmCap &&
        sort === "relevance" &&
        relevance <= best[bmCap - 1].score
      )
        continue;
      const url =
        candidate.url && /^https?:\/\//i.test(candidate.url)
          ? candidate.url
          : null;
      const record: AtlasRecord = {
        id: candidate.id,
        evidenceId: null,
        title: candidate.title,
        url,
        text: candidate.text,
        source: candidate.source,
        createdAt: candidate.createdAt,
        why: candidate.why,
        receiptId: null,
        observations: 1,
        kind: "bookmark",
        summary: candidate.summary || "",
        tags: [...new Set(bmTags)],
        facts: {},
        keywords: "",
        status: "local",
        aiModel: null,
      };
      best.push({ record, score: relevance });
      best.sort(compare);
      if (best.length > bmCap) best.pop();
    }
    ranked.push(...best);
  }

  ranked.sort(compare);
  const unique = new Map<string, AtlasRecord>();
  for (const { record } of ranked) {
    if (!unique.has(record.id)) unique.set(record.id, record);
  }
  const all = [...unique.values()];
  let totalMatched = all.length;
  if (atlasRows.length === scanCap) {
    const { items } = db
      .prepare(
        `${verdicts}SELECT count(DISTINCT coalesce(m.projectId,evidence.entity)) items ${from}`,
      )
      .get(...params, ...named) as { items: number };
    totalMatched += items - new Set(atlasRows.map((row) => row.id)).size;
  }
  return { records: all.slice(offset, offset + limit), totalMatched };
}

export function recall(
  db: Connection,
  owner: string,
  query: string,
  includeBookmarks = true,
) {
  return queryDatabase(db, owner, {
    q: query,
    includeBookmarks,
    limit: 30,
  }).records;
}

export function history(db: Connection, owner: string, entity: string) {
  return db
    .prepare(
      `SELECT receipt.id,receipt.source,receipt.externalId,receipt.createdAt,receipt.why,receipt.raw
    FROM atlasEvidence evidence JOIN atlasMembers m ON m.evidenceId=evidence.evidenceId
    JOIN atlasReceipts receipt ON receipt.id=evidence.receipt AND receipt.owner=evidence.owner
    WHERE evidence.owner=? AND (evidence.entity=? OR m.projectId=?) ORDER BY receipt.createdAt DESC, evidence.rowid DESC LIMIT 50`,
    )
    .all(owner, entity, entity);
}

/** Every capture that holds a copy of this item. */
export function entityReceipts(db: Connection, owner: string, entity: string) {
  return (
    db
      .prepare(
        `SELECT DISTINCT e.receipt FROM atlasEvidence e
         JOIN atlasMembers m ON m.evidenceId=e.evidenceId
         WHERE e.owner=? AND (e.entity=? OR m.projectId=?)`,
      )
      .all(owner, entity, entity) as { receipt: string }[]
  ).map((row) => row.receipt);
}

/**
 * Structure already given to another observation of the same URL or note.
 * What came in after that, such as a new README, isn't covered by it.
 */
export function structuredTwin(
  db: Connection,
  owner: string,
  entity: string,
  evidenceId = 0,
): StructureInput | null {
  const row = db
    .prepare(
      `SELECT rec.kind,rec.title,rec.summary,rec.tagsJson,rec.factsJson,rec.keywords,rec.aiModel
       FROM atlasEvidence e
       JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE e.owner=? AND e.entity=? AND rec.status IN ('indexed','edited')
         AND NOT EXISTS (SELECT 1 FROM atlasRecords own
           WHERE own.evidenceId=? AND own.aiModel IS NOT NULL AND own.updatedAt>=rec.updatedAt)
       ORDER BY rec.updatedAt DESC LIMIT 1`,
    )
    .get(owner, entity, evidenceId) as
    | {
        kind: string;
        title: string;
        summary: string;
        tagsJson: string;
        factsJson: string;
        keywords: string;
        aiModel: string | null;
      }
    | undefined;
  if (!row) return null;
  return {
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    tags: JSON.parse(row.tagsJson) as string[],
    facts: JSON.parse(row.factsJson) as Record<string, string>,
    keywords: row.keywords,
    status: "indexed",
    aiModel: row.aiModel,
  };
}

/** The items saved for exactly this address, the newest first. */
export function findByUrl(db: Connection, owner: string, url: string) {
  const parsed = new URL(url);
  // With and without the slash at the end is the same page.
  const other = new URL(url);
  other.pathname = parsed.pathname.endsWith("/")
    ? parsed.pathname.slice(0, -1)
    : `${parsed.pathname}/`;
  const entities = [parsed.href, other.href].map((href) =>
    digest([owner, "link", canonical(href), null]),
  );
  return db
    .prepare(
      `SELECT e.evidenceId,e.url,e.receipt,r.externalId,coalesce(rec.title,e.title) title
       FROM atlasEvidence e JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE e.owner=? AND e.entity IN (?,?)
       ORDER BY r.createdAt DESC, e.evidenceId DESC`,
    )
    .all(owner, ...entities) as {
    evidenceId: number;
    url: string;
    receipt: string;
    externalId: string | null;
    title: string;
  }[];
}

/** Everything about one item that changeItem() can change. */
export interface ItemState {
  url: string | null;
  entity: string;
  title: string;
  why: string | null;
  record: (StructureInput & { status: AtlasStatus }) | null;
}

export function itemState(
  db: Connection,
  owner: string,
  evidenceId: number,
): ItemState | null {
  const row = db
    .prepare(
      `SELECT e.receipt,r.why FROM atlasEvidence e
       JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
       WHERE e.owner=? AND e.evidenceId=?`,
    )
    .get(owner, evidenceId) as
    | { receipt: string; why: string | null }
    | undefined;
  const copy =
    row &&
    syncedCopies(db, owner, row.receipt).find(
      (item) => item.evidenceId === evidenceId,
    );
  if (!copy) return null;
  const { url, entity, title, record } = copy;
  return { url, entity, title, why: row.why, record };
}

/**
 * Changes a saved item in place. What was originally captured stays as it is,
 * and passing an earlier itemState() puts everything back.
 */
export function changeItem(
  db: Connection,
  owner: string,
  evidenceId: number,
  change: Partial<ItemState>,
) {
  const before = itemState(db, owner, evidenceId);
  if (!before) return false;
  const next = { ...before, ...change };
  if (change.url && !change.entity)
    next.entity = digest([owner, "link", canonical(change.url), null]);
  if (CREDENTIAL_RE.test(JSON.stringify([next.url, next.title, next.why])))
    throw new CaptureError("Remove credentials before saving.");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `UPDATE atlasReceipts SET why=? WHERE owner=? AND id=(
         SELECT receipt FROM atlasEvidence WHERE evidenceId=? AND owner=?)`,
    ).run(next.why, owner, evidenceId, owner);
    db.prepare(
      "UPDATE atlasEvidence SET url=?,entity=?,title=? WHERE evidenceId=? AND owner=?",
    ).run(next.url, next.entity, next.title, evidenceId, owner);
    // Writing the record is also what updates the search index.
    writeStructureTx(
      db,
      owner,
      evidenceId,
      next.title,
      !!next.url,
      next.record ?? { title: next.title, status: "raw" },
      new Date().toISOString(),
    );
    db.exec("COMMIT");
    refreshItems(db, owner);
    return true;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Adds the owner's own words to an item, unless they are already there. */
export function addContext(
  db: Connection,
  owner: string,
  evidenceId: number,
  text: string,
) {
  const state = itemState(db, owner, evidenceId);
  if (!state) return false;
  const news = text
    .split("\n")
    .filter((line) => line.trim() && !state.why?.includes(line.trim()))
    .join("\n");
  if (!news) return true;
  const why = [state.why, news].filter(Boolean).join("\n");
  return changeItem(db, owner, evidenceId, { why });
}

/** Rename or merge tags across one owner's records. Returns records changed. */
export function renameTags(
  db: Connection,
  owner: string,
  mapping: Record<string, string | null>,
  now = new Date().toISOString(),
) {
  const merges = new Map<string, string | null>();
  for (const [from, to] of Object.entries(mapping)) {
    const a = normalizeTag(from);
    const b = to === null ? null : normalizeTag(to);
    if (a && b !== "" && a !== b) merges.set(a, b);
  }
  if (!merges.size) return 0;
  const affected = new Set<number>();
  const find = db.prepare(
    "SELECT evidenceId FROM atlasTags WHERE owner=? AND tag=?",
  );
  for (const from of merges.keys())
    for (const row of find.all(owner, from) as { evidenceId: number }[])
      affected.add(row.evidenceId);
  const read = db.prepare(
    `SELECT rec.kind,rec.title,rec.summary,rec.tagsJson,rec.factsJson,rec.keywords,rec.status,rec.aiModel,
       e.title fallbackTitle,e.url
     FROM atlasRecords rec JOIN atlasEvidence e ON e.evidenceId=rec.evidenceId AND e.owner=rec.owner
     WHERE rec.owner=? AND rec.evidenceId=?`,
  );
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const evidenceId of affected) {
      const row = read.get(owner, evidenceId) as
        | {
            kind: string;
            title: string;
            summary: string;
            tagsJson: string;
            factsJson: string;
            keywords: string;
            status: AtlasStatus;
            aiModel: string | null;
            fallbackTitle: string;
            url: string | null;
          }
        | undefined;
      if (!row) continue;
      const tags = (JSON.parse(row.tagsJson) as string[]).flatMap((tag) => {
        const to = merges.get(tag);
        return to === null ? [] : (to ?? tag);
      });
      writeStructureTx(
        db,
        owner,
        evidenceId,
        row.fallbackTitle,
        !!row.url,
        {
          kind: row.kind,
          title: row.title,
          summary: row.summary,
          tags,
          facts: JSON.parse(row.factsJson) as Record<string, string>,
          keywords: row.keywords,
          status: row.status,
          aiModel: row.aiModel,
        },
        now,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return affected.size;
}

/** Put records the AI could not organise back in the queue. */
export function requeueFailed(db: Connection, owner: string) {
  return db
    .prepare(
      "UPDATE atlasRecords SET status='raw' WHERE owner=? AND status='failed'",
    )
    .run(owner).changes;
}

/** Requeue organised records so the AI librarian can reorganise with new instructions. */
export function requeueAll(
  db: Connection,
  owner: string,
  includeEdited = false,
) {
  const statuses = includeEdited
    ? "('indexed','edited','failed')"
    : "('indexed','failed')";
  return db
    .prepare(
      `UPDATE atlasRecords SET status='raw' WHERE owner=? AND status IN ${statuses}`,
    )
    .run(owner).changes;
}

/** Count Karakeep bookmarks for this owner that haven't been bridged into Atlas yet. */
export function unsyncedBookmarkCount(db: Connection, owner: string) {
  const row = db
    .prepare(
      `SELECT count(*) count FROM bookmarks b
       LEFT JOIN bookmarkLinks l ON l.id=b.id
       LEFT JOIN bookmarkTexts t ON t.id=b.id
       WHERE b.userId=?
         AND (l.url IS NOT NULL OR trim(coalesce(t.text,b.title,b.note,'')) != '')
         AND NOT EXISTS (
           SELECT 1 FROM atlasReceipts r
           WHERE r.owner=b.userId AND r.externalId='karakeep:'||b.id
         )`,
    )
    .get(owner) as { count: number };
  return row.count;
}

function deterministicUuid(parts: unknown[]) {
  const hex = digest(parts);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Bring Karakeep bookmarks (including mobile/web imports) into the unified Atlas database. */
export function syncKarakeepBookmarks(db: Connection, owner: string) {
  const rows = db
    .prepare(
      `SELECT b.id,
        coalesce(b.title,l.title,l.url,substr(t.text,1,120),'') title,
        l.url,
        l.description,
        t.text noteText,
        b.note,
        b.summary,
        coalesce(b.source,'Bookmark') source,
        strftime('%Y-%m-%dT%H:%M:%SZ',b.lastSavedAt,'unixepoch') createdAt,
        (SELECT group_concat(tag.name,char(31)) FROM tagsOnBookmarks attached
         JOIN bookmarkTags tag ON tag.id=attached.tagId
         WHERE attached.bookmarkId=b.id AND tag.userId=b.userId) rawTags,
        (SELECT group_concat(list.name,char(31)) FROM bookmarksInLists bl
         JOIN bookmarkLists list ON list.id=bl.listId
         WHERE bl.bookmarkId=b.id AND list.userId=b.userId) rawLists
       FROM bookmarks b
       LEFT JOIN bookmarkLinks l ON l.id=b.id
       LEFT JOIN bookmarkTexts t ON t.id=b.id
       WHERE b.userId=?
         AND NOT EXISTS (
           SELECT 1 FROM atlasReceipts r
           WHERE r.owner=b.userId AND r.externalId='karakeep:'||b.id
         )
       ORDER BY b.lastSavedAt DESC`,
    )
    .all(owner) as {
    id: string;
    title: string;
    url: string | null;
    description: string | null;
    noteText: string | null;
    note: string | null;
    summary: string | null;
    source: string;
    createdAt: string;
    rawTags: string | null;
    rawLists: string | null;
  }[];

  let added = 0;
  let skipped = 0;
  for (const bm of rows) {
    let url: string | null = null;
    if (bm.url) {
      try {
        const u = new URL(bm.url.trim());
        if (u.protocol === "http:" || u.protocol === "https:") url = u.href;
      } catch {
        url = null;
      }
    }
    const title = bm.title.replace(/\s+/g, " ").trim().slice(0, 300);
    const notes = [bm.noteText, bm.description, bm.summary, bm.note]
      .map((s) => (s ?? "").trim())
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000);
    if ((bm.url && !url) || (!url && !title && !notes)) {
      skipped++;
      continue;
    }
    const lists = bm.rawLists
      ? bm.rawLists
          .split("\x1f")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const tags = [...(bm.rawTags ? bm.rawTags.split("\x1f") : []), ...lists]
      .map(normalizeTag)
      .filter(Boolean)
      .slice(0, 10);
    const text = [url ? `${title} ${url}`.trim() : title, notes]
      .filter(Boolean)
      .join("\n");
    const why =
      [bm.note?.trim(), lists.length ? `Lists: ${lists.join(" › ")}` : ""]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 2000) || undefined;
    const sourceLabel =
      bm.source === "import" ? "Bookmarks Import" : bm.source || "Bookmark";
    const externalId = `karakeep:${bm.id}`;
    const requestId = deterministicUuid(["karakeep-bridge", owner, bm.id]);
    try {
      const res = capture(
        db,
        owner,
        { requestId, text, why, source: sourceLabel, externalId },
        bm.createdAt || new Date().toISOString(),
      );
      const entries = receiptEntries(db, owner, res.receiptId);
      for (const entry of entries?.entries ?? []) {
        saveStructure(db, owner, entry.evidenceId, {
          title: entry.title,
          kind: entry.url ? "link" : "note",
          tags,
          status: "raw",
          aiModel: null,
        });
      }
      added++;
    } catch {
      skipped++;
    }
  }
  return { added, skipped, total: rows.length };
}
