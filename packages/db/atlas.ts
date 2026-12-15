import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

type Connection = Pick<Database.Database, "prepare" | "exec">;
export interface Capture {
  requestId: string;
  text: string;
  why?: string;
  source?: string;
  externalId?: string;
  account?: string;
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

function extract(owner: string, input: Capture) {
  if (
    !input.text.trim() ||
    input.text.length > 32000 ||
    /(?:-----BEGIN [\w ]*PRIVATE KEY|\b(?:password|api[_-]?key|access_token|token|secret|signature)\s*[:=]|\bBearer\s+\S+|\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,})/i.test(
      JSON.stringify(input),
    )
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
    const links = line.match(/https?:\/\/[^\s<>"`]+/gi) ?? [];
    if (!links.length) {
      notes.push(line);
      continue;
    }
    for (const raw of links) {
      const url = raw.replace(/[.,;!]+$/, "");
      let key: string;
      try {
        key = canonical(url);
      } catch {
        throw new CaptureError("Invalid URL or embedded credentials.");
      }
      const entity = digest([owner, "link", key, input.account ?? null]);
      const title =
        line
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
    return { receiptId, tasks, count: entries.size };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function undo(db: Connection, owner: string, id: string) {
  return (
    db
      .prepare("DELETE FROM atlasReceipts WHERE owner=? AND id=?")
      .run(owner, id).changes === 1
  );
}

const stop = new Set(
  "what when where was the that thing i my to for it do a of and with me already have which is in on site website an are about can could did does you please show find get tell give recall remember search look up saved save bookmark bookmarks bookmarked links link tagged tags capture captures captured from were this those these there how who we our had has any some again".split(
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

export function recall(
  db: Connection,
  owner: string,
  query: string,
  includeBookmarks = true,
) {
  const tokens = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu))];
  const terms = tokens.filter((term) => !stop.has(term)).slice(0, 16);
  if (query.trim() && !terms.length) terms.push(...tokens.slice(0, 8));
  if (query.trim() && !terms.length) return [];
  const expanded = terms.map(
    (term) =>
      synonyms.find((group) => group.split(" ").includes(term))?.split(" ") ?? [
        term,
      ],
  );
  const search = expanded
    .flat()
    .map((term) => `"${term}"*`)
    .join(" OR ");
  const match = `tenant:"${Buffer.from(owner).toString("hex")}" AND {title body why source}:(${search})`;
  const rows = db
    .prepare(`SELECT evidence.entity id,evidence.title,evidence.url,evidence.body text,
    receipt.source,receipt.createdAt,receipt.why,receipt.id receiptId,
    (SELECT count(*) FROM atlasEvidence other WHERE other.owner=evidence.owner AND other.entity=evidence.entity) observations
    FROM ${search ? "atlasIndex JOIN atlasEvidence evidence ON evidence.rowid=atlasIndex.rowid" : "atlasEvidence evidence"}
    JOIN atlasReceipts receipt ON receipt.id=evidence.receipt AND receipt.owner=evidence.owner
    WHERE evidence.owner=? ${search ? "AND atlasIndex MATCH ?" : ""}
    ORDER BY ${search ? "rank," : ""} receipt.createdAt DESC, evidence.rowid DESC LIMIT 120`)
    .all(owner, ...(search ? [match] : [])) as AtlasRecord[];
  const literal = query.trim().toLowerCase();
  // Tokens contain only letters and numbers. Match word prefixes like Atlas FTS
  // so short terms such as "ai" don't match the middle of "email".
  const patterns = expanded.map(
    (group) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${group.join("|")})`, "u"),
  );
  function score(body: string) {
    const lower = body.toLowerCase();
    let matches = 0;
    for (const pattern of patterns) {
      if (pattern.test(lower)) matches++;
    }
    return matches && lower.includes(literal) ? 100 + matches : matches;
  }
  const ranked = rows.map((record) => ({
    record,
    score: score(
      [record.title, record.text, record.why, record.url, record.source].join(
        " ",
      ),
    ),
  }));
  function compare(
    left: (typeof ranked)[number],
    right: (typeof ranked)[number],
  ) {
    return (
      right.score - left.score ||
      right.record.createdAt.localeCompare(left.record.createdAt)
    );
  }
  if (includeBookmarks) {
    // Karakeep bookmarks have no local FTS index. Stream this owner's metadata
    // and keep only the best 30, so older exact hits survive broad queries.
    const candidates = db
      .prepare(`SELECT bookmarks.id,coalesce(bookmarks.title,link.title,link.url,substr(note.text,1,100),'Bookmark') title,
      link.url,substr(coalesce(note.text,link.description,bookmarks.summary,''),1,4000) text,
      coalesce(bookmarks.source,'Bookmark') source,strftime('%Y-%m-%dT%H:%M:%SZ',bookmarks.lastSavedAt,'unixepoch') createdAt,
      bookmarks.note why,NULL receiptId,1 observations,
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
      LEFT JOIN bookmarkLinks link ON link.id=bookmarks.id LEFT JOIN bookmarkTexts note ON note.id=bookmarks.id
      WHERE bookmarks.userId=? ORDER BY bookmarks.lastSavedAt DESC
      ${literal ? "" : "LIMIT 30"}`)
      .iterate(owner) as Iterable<AtlasRecord & { searchable: string }>;
    const best: typeof ranked = [];
    for (const candidate of candidates) {
      const relevance = score(candidate.searchable);
      if (literal && !relevance) continue;
      if (best.length === 30 && relevance <= best[29].score) continue;
      const { searchable: _, ...record } = candidate;
      best.push({ record, score: relevance });
      best.sort(compare);
      if (best.length > 30) best.pop();
    }
    ranked.push(...best);
  }
  ranked.sort(compare);
  const unique = new Map<string, AtlasRecord>();
  for (const { record } of ranked) {
    if (record.url && !/^https?:\/\//i.test(record.url)) record.url = null;
    if (!unique.has(record.id)) unique.set(record.id, record);
  }
  return [...unique.values()].slice(0, 30);
}

export function history(db: Connection, owner: string, entity: string) {
  return db
    .prepare(`SELECT receipt.id,receipt.source,receipt.externalId,receipt.createdAt,receipt.why,receipt.raw
    FROM atlasEvidence evidence JOIN atlasReceipts receipt ON receipt.id=evidence.receipt AND receipt.owner=evidence.owner
    WHERE evidence.owner=? AND evidence.entity=? ORDER BY receipt.createdAt DESC, evidence.rowid DESC LIMIT 50`)
    .all(owner, entity);
}

interface AtlasRecord {
  id: string;
  title: string;
  url: string | null;
  text: string;
  source: string;
  createdAt: string;
  why: string | null;
  receiptId: string | null;
  observations: number;
}
