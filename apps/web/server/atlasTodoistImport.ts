import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { db as database } from "@karakeep/db";
import {
  addContext,
  changeItem,
  findByUrl,
  itemState,
  queryDatabase,
  receiptEntries,
  syncKarakeepBookmarks,
} from "@karakeep/db/atlas";
import { bookmarks, bookmarkTexts } from "@karakeep/db/schema";
import serverConfig from "@karakeep/shared/config";
import logger from "@karakeep/shared/logger";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";
import { BookmarkTypes } from "@karakeep/shared/types/bookmarks";
import { createCallerFactory } from "@karakeep/trpc";
import { buildImpersonatingAuthedContext } from "@karakeep/trpc/lib/impersonate";
import { appRouter } from "@karakeep/trpc/routers/_app";

import type { TodoistMap } from "@/lib/todoistRules";
import { startLibrarian } from "./atlasLibrarian";
import { cleanUrl } from "./atlasLinks";
import { planFor } from "./atlasResolve";
import type { Plan, Resource, Written } from "./atlasResolve";
import { routing } from "./atlasSetup";
import { starSaved } from "./atlasStars";
import {
  completeTodo,
  openChildren,
  openTodos,
  readTodo,
  todoAccount,
  todoChanges,
  todoComments,
  todoistConnected,
  TodoistError,
  todoLabels,
  todoProjects,
  todoSections,
  todoUrl,
} from "./atlasTodoist";
import type { FullTodo } from "./atlasTodoist";
import {
  configSchema,
  fingerprint,
  lastChanged,
  matchTask,
  suggestConfig,
  writtenIn,
} from "./atlasTodoistRules";
import type { ImportConfig, Match } from "./atlasTodoistRules";

type Db = typeof database;

/**
 * waiting: found, until it has stayed unchanged for long enough.
 * importing: its links are being saved.
 * completing: everything is saved, and the task still has to be ticked off.
 * review: needs the owner. done, kept: finished, ticked off or left open.
 * ignored: was there before the owner chose only future matches. skipped: the
 * owner said no.
 */
export type TaskStatus =
  | "waiting"
  | "importing"
  | "completing"
  | "review"
  | "done"
  | "kept"
  | "ignored"
  | "skipped";

export type Reason =
  | "question"
  | "rule"
  | "save_failed"
  | "complete_failed"
  | "reopened"
  | "moved";

/** One saved link of a task, with what it became. */
export interface Saved {
  url: string | null;
  title: string;
  evidenceId: number;
  bookmarkId: string | null;
  created: boolean;
}

/** What the owner decided in Review. */
export const decisionSchema = z.strictObject({
  resources: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(160),
        url: z.string().trim().min(1).max(2000),
        description: z.string().trim().max(600).default(""),
        note: z.string().trim().max(8000).default(""),
        tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
      }),
    )
    .max(64)
    .default([]),
  /** Saves the task's own words instead of a link. */
  note: z.string().trim().max(8000).default(""),
  complete: z.boolean().default(true),
});
export type Decision = z.infer<typeof decisionSchema>;

interface TaskRow {
  taskId: string;
  account: string;
  status: TaskStatus;
  reason: Reason | null;
  ruleId: string | null;
  fingerprint: string;
  settleAt: number;
  retryAt: number;
  attempts: number;
  source: Written;
  plan: Plan | null;
  decision: Decision | null;
  saved: Saved[];
  createdAt: string;
  updatedAt: string;
}

interface State {
  config: ImportConfig | null;
  syncToken: string | null;
  checkedAt: string | null;
  okAt: string | null;
  error: Health | null;
}

/** What is stopping imports. "account" is a different one than the rules'. */
export type Health = TodoistError["code"] | "account" | "unexpected";

const MAX_ATTEMPTS = 5;
const LEASE = 10 * 60_000;
/** How often everything is looked at again, in case a change was missed. */
const RECONCILE = 3600_000;
const ACTIVE = "'waiting','importing','completing'";

export function readState(db: Db, owner: string): State {
  const row = db.$client
    .prepare(
      "SELECT config,syncToken,checkedAt,okAt,error FROM atlasTodoist WHERE owner=?",
    )
    .get(owner) as (Omit<State, "config"> & { config: string }) | undefined;
  if (!row)
    return {
      config: null,
      syncToken: null,
      checkedAt: null,
      okAt: null,
      error: null,
    };
  return { ...row, config: configSchema.parse(JSON.parse(row.config)) };
}

function writeConfig(db: Db, owner: string, config: ImportConfig) {
  db.$client
    .prepare(
      `INSERT INTO atlasTodoist(owner,config) VALUES (?,?)
       ON CONFLICT(owner) DO UPDATE SET config=excluded.config`,
    )
    .run(owner, JSON.stringify(configSchema.parse(config)));
}

function hydrate(row: Record<string, unknown>): TaskRow {
  const parse = (value: unknown) =>
    typeof value === "string" ? JSON.parse(value) : null;
  return {
    ...row,
    source: parse(row.source),
    plan: parse(row.plan),
    decision: parse(row.decision),
    saved: parse(row.saved),
  } as unknown as TaskRow;
}

function taskRows(
  db: Db,
  owner: string,
  account: string,
  where = "1",
  ...params: (string | number)[]
) {
  return (
    db.$client
      .prepare(
        `SELECT * FROM atlasTodoistTasks WHERE owner=? AND account=? AND ${where}`,
      )
      .all(owner, account, ...params) as Record<string, unknown>[]
  ).map(hydrate);
}

function writeTask(
  db: Db,
  owner: string,
  row: TaskRow,
  change: Partial<TaskRow> = {},
) {
  Object.assign(row, change, { updatedAt: new Date().toISOString() });
  db.$client
    .prepare(
      `INSERT INTO atlasTodoistTasks(owner,account,taskId,status,reason,ruleId,fingerprint,settleAt,retryAt,attempts,source,plan,decision,saved,createdAt,updatedAt)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(owner,account,taskId) DO UPDATE SET
         status=excluded.status, reason=excluded.reason, ruleId=excluded.ruleId,
         fingerprint=excluded.fingerprint, settleAt=excluded.settleAt,
         retryAt=excluded.retryAt, attempts=excluded.attempts,
         source=excluded.source, plan=excluded.plan, decision=excluded.decision,
         saved=excluded.saved, updatedAt=excluded.updatedAt`,
    )
    .run(
      owner,
      row.account,
      row.taskId,
      row.status,
      row.reason,
      row.ruleId,
      row.fingerprint,
      row.settleAt,
      row.retryAt,
      row.attempts,
      JSON.stringify(row.source),
      row.plan && JSON.stringify(row.plan),
      row.decision && JSON.stringify(row.decision),
      JSON.stringify(row.saved),
      row.createdAt,
      row.updatedAt,
    );
}

function newRow(
  account: string,
  task: FullTodo,
  match: Match,
  status: TaskStatus,
  settleAt = 0,
): TaskRow {
  const now = new Date().toISOString();
  return {
    taskId: task.id,
    account,
    status,
    reason: null,
    ruleId: match.rule.id,
    fingerprint: "",
    settleAt,
    retryAt: 0,
    attempts: 0,
    source: writtenIn(task, []),
    plan: null,
    decision: null,
    saved: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** Lets go of a task that isn't to be imported, keeping what was saved. */
function release(db: Db, owner: string, row: TaskRow) {
  if (row.saved.length)
    return writeTask(db, owner, row, { status: "kept", reason: "moved" });
  db.$client
    .prepare(
      "DELETE FROM atlasTodoistTasks WHERE owner=? AND account=? AND taskId=?",
    )
    .run(owner, row.account, row.taskId);
}

async function readMap(owner: string): Promise<TodoistMap> {
  const [projects, sections, labels] = await Promise.all([
    todoProjects(owner),
    todoSections(owner),
    todoLabels(owner),
  ]);
  return { projects, sections, labels };
}

const caller = createCallerFactory(appRouter);
async function bookmarkApi(db: Db, owner: string) {
  return caller(await buildImpersonatingAuthedContext(owner, db));
}
type BookmarkApi = Awaited<ReturnType<typeof bookmarkApi>>;

function mergeNote(note: string | null | undefined, extra: string) {
  const news = extra
    .split("\n")
    .filter((line) => line.trim() && !note?.includes(line.trim()))
    .join("\n");
  return news ? [note, news].filter(Boolean).join("\n") : null;
}

/** The atlas item of a bookmark, once it has been brought over. */
function itemOf(db: Db, owner: string, bookmarkId: string) {
  const receipt = db.$client
    .prepare(
      "SELECT id FROM atlasReceipts WHERE owner=? AND externalId=? LIMIT 1",
    )
    .get(owner, `karakeep:${bookmarkId}`) as { id: string } | undefined;
  return receipt
    ? receiptEntries(db.$client, owner, receipt.id)?.entries[0]?.evidenceId
    : undefined;
}

/**
 * Saves one link, or adds the owner's words to what is already saved for it.
 * Safe to repeat: nothing is saved or added twice.
 */
export async function saveResource(
  db: Db,
  owner: string,
  resource: Pick<
    Resource,
    "title" | "url" | "description" | "note" | "tags" | "how"
  >,
  destination: { listId: string; tags: string[] },
): Promise<Saved> {
  const url = cleanUrl(resource.url);
  if (!url) throw new Error("Not a web address");
  const api = await bookmarkApi(db, owner);
  syncKarakeepBookmarks(db.$client, owner);
  const known = findByUrl(db.$client, owner, url);
  let bookmarkId =
    known
      .find(({ externalId }) => externalId?.startsWith("karakeep:"))
      ?.externalId?.slice("karakeep:".length) ?? null;
  const bookmark = bookmarkId
    ? await api.bookmarks.getBookmark({ bookmarkId }).catch(() => null)
    : null;
  if (!bookmark) bookmarkId = null;
  const tags = [...new Set([...destination.tags, ...resource.tags])];
  let created = false;

  if (bookmark) {
    const note = mergeNote(bookmark.note, resource.note);
    if (note)
      await api.bookmarks.updateBookmark({ bookmarkId: bookmark.id, note });
  } else if (!known.length || destination.listId) {
    // Collections hold bookmarks, so choosing one makes a bookmark either way.
    const added = await api.bookmarks.createBookmark({
      type: BookmarkTypes.LINK,
      url,
      title: resource.title,
      note: resource.note || undefined,
      summary: resource.description || undefined,
      // Finds a bookmark that is already there without changing it.
      source: "import",
    });
    bookmarkId = added.id;
    created = !added.alreadyExists;
    if (added.alreadyExists) {
      const note = mergeNote(added.note, resource.note);
      if (note)
        await api.bookmarks.updateBookmark({ bookmarkId: added.id, note });
    }
  }
  if (bookmarkId) {
    if (tags.length)
      await api.bookmarks.updateTags({
        bookmarkId,
        attach: tags.map((tagName) => ({ tagName })),
        detach: [],
      });
    if (destination.listId)
      await api.lists.addToList({ bookmarkId, listId: destination.listId });
    syncKarakeepBookmarks(db.$client, owner);
  }

  const evidenceId = bookmarkId
    ? itemOf(db, owner, bookmarkId)
    : known[0]?.evidenceId;
  const state = evidenceId && itemState(db.$client, owner, evidenceId);
  if (!evidenceId || !state) throw new Error("The item can't be read back");
  if (resource.note) addContext(db.$client, owner, evidenceId, resource.note);
  if (created && (resource.how === "chosen" || resource.how === "pinned"))
    // Marked as the owner's words, so the organiser leaves them alone.
    changeItem(db.$client, owner, evidenceId, {
      title: resource.title,
      record: {
        ...state.record,
        title: resource.title,
        summary: resource.description,
        tags: [...new Set([...(state.record?.tags ?? []), ...tags])],
        status: "edited",
      },
    });
  else if (!created && tags.length && state.record)
    changeItem(db.$client, owner, evidenceId, {
      record: {
        ...state.record,
        tags: [...new Set([...(state.record.tags ?? []), ...tags])],
      },
    });
  return { url, title: resource.title, evidenceId, bookmarkId, created };
}

async function saveNote(
  db: Db,
  owner: string,
  taskId: string,
  title: string,
  text: string,
  destination: { listId: string; tags: string[] },
): Promise<Saved> {
  const api: BookmarkApi = await bookmarkApi(db, owner);
  const sourceUrl = todoUrl(taskId);
  const [known] = await db
    .select({ id: bookmarks.id })
    .from(bookmarkTexts)
    .innerJoin(bookmarks, eq(bookmarks.id, bookmarkTexts.id))
    .where(
      and(eq(bookmarks.userId, owner), eq(bookmarkTexts.sourceUrl, sourceUrl)),
    )
    .limit(1);
  const bookmarkId =
    known?.id ??
    (
      await api.bookmarks.createBookmark({
        type: BookmarkTypes.TEXT,
        title,
        text,
        sourceUrl,
        source: "import",
      })
    ).id;
  if (destination.tags.length)
    await api.bookmarks.updateTags({
      bookmarkId,
      attach: destination.tags.map((tagName) => ({ tagName })),
      detach: [],
    });
  if (destination.listId)
    await api.lists.addToList({ bookmarkId, listId: destination.listId });
  syncKarakeepBookmarks(db.$client, owner);
  const evidenceId = itemOf(db, owner, bookmarkId);
  if (!evidenceId) throw new Error("The note can't be read back");
  return { url: null, title, evidenceId, bookmarkId, created: !known };
}

/** Reads a saved item back, and makes sure a normal search finds it. */
export async function verifySaved(
  db: Db,
  owner: string,
  saved: Saved,
  note: string,
) {
  const state = itemState(db.$client, owner, saved.evidenceId);
  if (!state) return false;
  if (saved.bookmarkId) {
    const api = await bookmarkApi(db, owner);
    const bookmark = await api.bookmarks
      .getBookmark({ bookmarkId: saved.bookmarkId })
      .catch(() => null);
    if (!bookmark) return false;
    if (
      saved.url &&
      (bookmark.content.type !== BookmarkTypes.LINK ||
        findByUrl(db.$client, owner, bookmark.content.url)[0]?.url !==
          findByUrl(db.$client, owner, saved.url)[0]?.url)
    )
      return false;
  }
  if (saved.url && !findByUrl(db.$client, owner, saved.url).length)
    return false;
  if (
    note &&
    saved.url &&
    note
      .split("\n")
      .some((line) => line.trim() && !state.why?.includes(line.trim()))
  )
    return false;
  const title = state.record?.title ?? state.title;
  return queryDatabase(db.$client, owner, {
    q: `${title} ${saved.url ? new URL(saved.url).hostname : ""}`,
    limit: 100,
  }).records.some(
    (record) =>
      record.evidenceId === saved.evidenceId ||
      (!!state.url && record.id === state.entity),
  );
}

interface Running {
  timer: ReturnType<typeof setTimeout> | null;
  controller: AbortController | null;
  fullAt: number;
  map: { account: string; map: TodoistMap } | null;
}
const running: Map<string, Running> = ((
  globalThis as { __atlasTodoistImport?: Map<string, Running> }
).__atlasTodoistImport ??= new Map());

function runner(owner: string) {
  let entry = running.get(owner);
  if (!entry) {
    entry = { timer: null, controller: null, fullAt: 0, map: null };
    running.set(owner, entry);
  }
  return entry;
}

/** Only one check runs at a time, even with more than one server. */
function lease(db: Db, owner: string, token: string) {
  const now = Date.now();
  return (
    db.$client
      .prepare(
        "UPDATE atlasTodoist SET lease=?,leaseUntil=? WHERE owner=? AND (leaseUntil<? OR lease=?)",
      )
      .run(token, now + LEASE, owner, now, token).changes === 1
  );
}

interface Run {
  db: Db;
  owner: string;
  account: string;
  /** Proves that this check is still the one allowed to work. */
  token: string;
  map: TodoistMap;
  signal: AbortSignal;
}

/** Thrown once the owner turns importing off, or another check took over. */
class Stopped extends Error {}
function stillOn({ db, owner, account, token, signal }: Run) {
  const { config } = readState(db, owner);
  if (
    signal.aborted ||
    !config?.enabled ||
    config.account !== account ||
    !lease(db, owner, token)
  )
    throw new Stopped();
  return config;
}

async function snapshot(owner: string, taskId: string) {
  const task = await readTodo(owner, taskId);
  if (!task || task.checked) return null;
  const comments = await todoComments(owner, taskId);
  return { task, comments, print: fingerprint(task, comments) };
}

export function toolsFor(
  db: Db,
  owner: string,
  config: ImportConfig,
  signal: AbortSignal,
) {
  const { targets, prefs } = routing(owner);
  return {
    db: db.$client,
    owner,
    overrides: config.overrides,
    lookup: config.lookup,
    searxng: config.searxng,
    targets: config.ai ? targets : [],
    prefs,
    signal,
  };
}

/** Takes one task as far as it can go. Every step is written down first. */
async function advance(run: Run, row: TaskRow) {
  const { db, owner, map, signal } = run;
  const config = stillOn(run);
  const now = await snapshot(owner, row.taskId);
  if (!now) {
    // Ticked off or deleted by someone else, or by us just before a restart.
    if (row.status === "completing") {
      writeTask(db, owner, row, { status: "done", reason: null, attempts: 0 });
      return row.saved.length > 0;
    }
    release(db, owner, row);
    return false;
  }
  const { task, comments, print } = now;
  if (print !== row.fingerprint) {
    const first = !row.fingerprint;
    const settleAt = first
      ? Math.max(
          row.settleAt,
          lastChanged(task, comments) + config.grace * 1000,
        )
      : Date.now() + config.grace * 1000;
    writeTask(db, owner, row, {
      fingerprint: print,
      source: writtenIn(task, comments),
      status: "waiting",
      reason: null,
      plan: null,
      decision: null,
      settleAt,
      attempts: 0,
    });
    if (settleAt > Date.now()) return false;
  }
  const children = await openChildren(owner, row.taskId);
  const match = matchTask(task, config, map, children.length > 0);
  if (!match || match.excluded) {
    release(db, owner, row);
    return false;
  }

  if (!row.plan || row.status === "waiting") {
    const plan = row.decision
      ? {
          questions: [],
          resources: row.decision.resources.map((resource) => ({
            ...resource,
            how: "chosen" as const,
          })),
        }
      : await planFor(row.source, toolsFor(db, owner, config, signal));
    const ask = row.decision
      ? null
      : plan.questions.length || !plan.resources.length
        ? "question"
        : match.after === "review"
          ? "rule"
          : null;
    writeTask(db, owner, row, {
      ruleId: match.rule.id,
      plan,
      status: ask ? "review" : "importing",
      reason: ask,
    });
    if (ask) return false;
  }

  const { rule } = match;
  let changed = false;
  if (row.status === "importing") {
    const keep = (saved: Saved) => {
      const others = row.saved.filter((item) => item.url !== saved.url);
      writeTask(db, owner, row, { saved: [...others, saved] });
      changed = true;
    };
    for (const resource of row.plan!.resources) {
      stillOn(run);
      const url = cleanUrl(resource.url);
      const before = row.saved.find((item) => item.url === url);
      // Saved before a restart, and still there with everything that was said.
      if (before && (await verifySaved(db, owner, before, resource.note)))
        continue;
      const saved = await saveResource(db, owner, resource, rule);
      if (!(await verifySaved(db, owner, saved, resource.note)))
        throw new Error("The saved item doesn't match");
      keep({ ...saved, created: saved.created || !!before?.created });
    }
    if (row.decision?.note && !row.saved.some((item) => !item.url)) {
      stillOn(run);
      const title = row.decision.note.split("\n")[0].slice(0, 160);
      const saved = await saveNote(
        db,
        owner,
        row.taskId,
        title,
        row.decision.note,
        rule,
      );
      if (!(await verifySaved(db, owner, saved, "")))
        throw new Error("The saved note doesn't match");
      keep(saved);
    }
    const complete = row.decision
      ? row.decision.complete
      : match.after === "complete";
    writeTask(db, owner, row, {
      status: complete ? "completing" : "kept",
      reason: null,
      attempts: 0,
      retryAt: 0,
    });
    if (!complete) return changed;
  }

  // Look once more right before ticking off, since saving takes a moment.
  const latest = await snapshot(owner, row.taskId);
  if (latest) {
    const config = stillOn(run);
    const children = await openChildren(owner, row.taskId);
    const match = matchTask(latest.task, config, map, children.length > 0);
    if (!match || match.excluded) {
      release(db, owner, row);
      return changed;
    }
    if (latest.print !== row.fingerprint) {
      writeTask(db, owner, row, {
        fingerprint: latest.print,
        source: writtenIn(latest.task, latest.comments),
        status: "waiting",
        plan: null,
        decision: null,
        settleAt: Date.now() + config.grace * 1000,
      });
      return changed;
    }
    stillOn(run);
    let failed: unknown;
    await completeTodo(owner, row.taskId).catch((error: unknown) => {
      failed = error;
    });
    // Even when the answer was lost, Todoist may have done it.
    const after = await readTodo(owner, row.taskId);
    if (after && !after.checked)
      throw failed ?? new Error("Todoist didn't tick it off");
  }
  writeTask(db, owner, row, { status: "done", reason: null, attempts: 0 });
  return true;
}

/** Brings the list of matching tasks up to date with Todoist. */
async function findMatches(
  db: Db,
  owner: string,
  config: ImportConfig,
  map: TodoistMap,
  changed: Set<string> | null,
  signal: AbortSignal,
) {
  const open = new Map(
    (await openTodos(owner, signal)).map((task) => [task.id, task]),
  );
  const parents = new Set([...open.values()].map((task) => task.parent_id));
  const rows = new Map(
    taskRows(db, owner, config.account).map((row) => [row.taskId, row]),
  );
  // Something was added or changed, so it's read again once that settles.
  const wait = (row: TaskRow) =>
    writeTask(db, owner, row, {
      status: "waiting",
      reason: null,
      fingerprint: "",
      attempts: 0,
      retryAt: 0,
      settleAt: Date.now() + config.grace * 1000,
    });
  for (const task of open.values()) {
    const row = rows.get(task.id);
    const match = matchTask(task, config, map, parents.has(task.id));
    if (!match || match.excluded) {
      if (row && !["kept", "done"].includes(row.status))
        release(db, owner, row);
      continue;
    }
    if (!row) {
      const settleAt =
        (lastChanged(task, []) || Date.now()) + config.grace * 1000;
      writeTask(db, owner, newRow(config.account, task, match, "waiting"), {
        settleAt,
      });
      continue;
    }
    if (row.status === "done") {
      // Todoist may list a task for a moment after it was ticked off.
      if (Date.now() - Date.parse(row.updatedAt) < 120_000) continue;
      // The owner put it back, so it's theirs now.
      writeTask(db, owner, row, { status: "skipped", reason: "reopened" });
      continue;
    }
    const settled = row.status === "review" || row.status === "kept";
    if (settled && (!changed || changed.has(task.id))) {
      const print = fingerprint(task, await todoComments(owner, task.id));
      if (print !== row.fingerprint) wait(row);
    } else if (row.status === "waiting" && changed?.has(task.id)) wait(row);
  }
  for (const row of rows.values())
    if (
      !open.has(row.taskId) &&
      ["waiting", "importing", "review", "ignored", "skipped"].includes(
        row.status,
      )
    )
      release(db, owner, row);
}

function setHealth(db: Db, owner: string, error: Health | null) {
  const now = new Date().toISOString();
  db.$client
    .prepare(
      `UPDATE atlasTodoist SET checkedAt=?,error=?,okAt=CASE WHEN ? IS NULL THEN ? ELSE okAt END WHERE owner=?`,
    )
    .run(now, error, error, now, owner);
}

/**
 * Checks Todoist once and moves every task along. Returns how many
 * milliseconds to wait before the next check, or null when it's off.
 */
export async function runImport(
  db: Db,
  owner: string,
  everything = false,
): Promise<number | null> {
  const start = readState(db, owner);
  if (!start.config?.enabled || !todoistConnected(owner)) return null;
  const every = start.config.every * 1000;
  const entry = runner(owner);
  const token = randomUUID();
  if (!lease(db, owner, token)) return Math.min(every, 30_000);
  const controller = new AbortController();
  entry.controller = controller;
  const { signal } = controller;
  let savedAny = false;
  try {
    const { config } = start;
    const me = await todoAccount(owner);
    if (me.id !== config.account) {
      setHealth(db, owner, "account");
      return every;
    }
    const changes = await todoChanges(owner, start.syncToken).catch(
      (error: unknown) => {
        // An old marker only means looking at everything again.
        if (error instanceof TodoistError && error.code === "invalid")
          return todoChanges(owner, null);
        throw error;
      },
    );
    const full =
      everything ||
      !changes.changed ||
      entry.map?.account !== me.id ||
      Date.now() - entry.fullAt > RECONCILE;
    if (full || !entry.map)
      entry.map = { account: me.id, map: await readMap(owner) };
    const { map } = entry.map;
    if (full || changes.changed?.size) {
      await findMatches(
        db,
        owner,
        config,
        map,
        full ? null : changes.changed,
        signal,
      );
      if (full) entry.fullAt = Date.now();
    }
    // Only now, so that a failure above sees the same changes again.
    db.$client
      .prepare("UPDATE atlasTodoist SET syncToken=? WHERE owner=?")
      .run(changes.token, owner);

    const due = taskRows(
      db,
      owner,
      config.account,
      `status IN (${ACTIVE}) AND settleAt<=? AND retryAt<=? ORDER BY createdAt`,
      Date.now(),
      Date.now(),
    );
    const run = { db, owner, account: me.id, token, map, signal };
    let down = false;
    for (const row of due) {
      try {
        savedAny = (await advance(run, row)) || savedAny;
      } catch (error) {
        if (error instanceof Stopped || signal.aborted) throw error;
        const code = error instanceof TodoistError ? error.code : null;
        if (code === "busy" || code === "sign_in" || code === "access")
          throw error;
        // Todoist being away says nothing about the task, so it keeps trying.
        if (code === "down") down = true;
        const attempts =
          code === "down"
            ? Math.min(row.attempts + 1, MAX_ATTEMPTS - 1)
            : row.attempts + 1;
        logger.warn(
          `[todoist] Importing a task failed (${attempts}/${MAX_ATTEMPTS}): ${error instanceof Error ? error.name : "error"}`,
        );
        const completing = row.status === "completing";
        if (attempts < MAX_ATTEMPTS)
          writeTask(db, owner, row, {
            attempts,
            retryAt: Date.now() + 30_000 * 2 ** attempts,
          });
        else
          writeTask(db, owner, row, {
            attempts,
            status: "review",
            reason: completing ? "complete_failed" : "save_failed",
          });
      }
    }
    setHealth(db, owner, down ? "down" : null);
    const next = db.$client
      .prepare(
        `SELECT min(max(settleAt,retryAt)) at FROM atlasTodoistTasks WHERE owner=? AND account=? AND status IN (${ACTIVE})`,
      )
      .get(owner, config.account) as { at: number | null };
    return next.at === null
      ? every
      : Math.min(every, Math.max(5_000, next.at - Date.now() + 500));
  } catch (error) {
    if (error instanceof Stopped || signal.aborted) return null;
    const code = error instanceof TodoistError ? error.code : "unexpected";
    if (code === "unexpected")
      logger.error(`[todoist] The import check failed: ${error}`);
    setHealth(db, owner, code);
    return error instanceof TodoistError && error.retryAfter
      ? Math.max(every, error.retryAfter * 1000)
      : every;
  } finally {
    entry.controller = null;
    db.$client
      .prepare(
        "UPDATE atlasTodoist SET lease=NULL,leaseUntil=0 WHERE owner=? AND lease=?",
      )
      .run(owner, token);
    if (savedAny) {
      void starSaved(db.$client, owner);
      const { targets, prefs } = routing(owner);
      if (prefs.ingest && targets.length)
        startLibrarian(db.$client, owner, targets, prefs);
    }
  }
}

function schedule(db: Db, owner: string, delay: number | null) {
  const entry = runner(owner);
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  if (delay === null) return;
  entry.timer = setTimeout(() => {
    void runImport(db, owner)
      .catch(() => 60_000)
      .then((next) => schedule(db, owner, next));
  }, delay);
  entry.timer.unref();
}

/** Starts checking for everyone who has it on, without a page being open. */
export function bootstrapTodoistImport(db: Db) {
  if (getReadOnlyModeError(serverConfig)) return;
  try {
    // A server that was stopped in the middle can't still hold its lease.
    db.$client.prepare("UPDATE atlasTodoist SET lease=NULL,leaseUntil=0").run();
    const owners = db.$client
      .prepare("SELECT owner FROM atlasTodoist")
      .all() as { owner: string }[];
    for (const { owner } of owners)
      if (readState(db, owner).config?.enabled) schedule(db, owner, 10_000);
  } catch {
    // The tables aren't there yet while building or testing.
  }
}

/** The matching tasks and what would happen to each. Changes nothing. */
export async function previewImport(db: Db, owner: string) {
  const config = readState(db, owner).config;
  if (!config) return { tasks: [], more: false };
  const signal = AbortSignal.timeout(110_000);
  const [map, open] = await Promise.all([
    readMap(owner),
    openTodos(owner, signal),
  ]);
  const parents = new Set(open.map((task) => task.parent_id));
  const matches = open.flatMap((task) => {
    const match = matchTask(task, config, map, parents.has(task.id));
    return match ? [{ task, match }] : [];
  });
  const shown = matches.slice(0, 25);
  const tools = toolsFor(db, owner, config, signal);
  const tasks: {
    taskId: string;
    url: string;
    title: string;
    ruleId: string;
    excluded: Match["excluded"];
    after: Match["after"];
    plan: Plan | null;
  }[] = [];
  const queue = shown.entries();
  await Promise.all(
    [1, 2, 3, 4].map(async () => {
      for (const [index, { task, match }] of queue) {
        const written = writtenIn(task, await todoComments(owner, task.id));
        tasks[index] = {
          taskId: task.id,
          url: todoUrl(task.id),
          title: written.title,
          ruleId: match.rule.id,
          excluded: match.excluded,
          after: match.after,
          plan: match.excluded ? null : await planFor(written, tools),
        };
      }
    }),
  );
  return { tasks, more: matches.length > shown.length };
}

/** Runs made-up or typed-in text through the same steps as a real task. */
export async function previewText(db: Db, owner: string, written: Written) {
  const config =
    readState(db, owner).config ?? configSchema.parse({ rules: [] });
  return planFor(
    written,
    toolsFor(db, owner, config, AbortSignal.timeout(80_000)),
  );
}

/** Everything the settings page shows. */
export async function importStatus(db: Db, owner: string) {
  const state = readState(db, owner);
  let account = "";
  let map: TodoistMap = { projects: [], sections: [], labels: [] };
  let connection: Health | null = null;
  if (!todoistConnected(owner)) connection = "sign_in";
  else
    try {
      [{ id: account }, map] = await Promise.all([
        todoAccount(owner),
        readMap(owner),
      ]);
    } catch (error) {
      connection = error instanceof TodoistError ? error.code : "unexpected";
    }
  if (!connection && state.config && account !== state.config.account)
    connection = "account";
  const config = state.config ?? suggestConfig(account, map);
  const present = (row: TaskRow) => ({
    taskId: row.taskId,
    url: todoUrl(row.taskId),
    title: row.source.title,
    status: row.status,
    reason: row.reason,
    ruleId: row.ruleId,
    plan: row.status === "review" ? row.plan : null,
    words: row.status === "review" ? row.source : null,
    saved: row.saved,
    updatedAt: row.updatedAt,
  });
  return {
    config,
    saved: !!state.config,
    connection,
    account,
    map: {
      projects: map.projects
        .filter((project) => !project.is_archived)
        .map(({ id, name, is_shared, workspace_id }) => ({
          id,
          name,
          personal: !is_shared && !workspace_id,
        })),
      sections: map.sections
        .filter((section) => !section.is_archived)
        .map(({ id, name, project_id }) => ({
          id,
          name,
          projectId: project_id,
        })),
      labels: map.labels.map(({ id, name }) => ({ id, name })),
    },
    checkedAt: state.checkedAt,
    okAt: state.okAt,
    error: state.error,
    review: taskRows(
      db,
      owner,
      config.account,
      "status='review' ORDER BY updatedAt DESC LIMIT 50",
    ).map(present),
    activity: taskRows(
      db,
      owner,
      config.account,
      "status NOT IN ('review','ignored') ORDER BY updatedAt DESC LIMIT 20",
    ).map(present),
  };
}

export function saveConfig(db: Db, owner: string, config: ImportConfig) {
  // Turning it on or off has its own switch, which also asks what to include.
  const enabled = readState(db, owner).config?.enabled ?? false;
  writeConfig(db, owner, { ...config, enabled });
  runner(owner).fullAt = 0;
  if (enabled) schedule(db, owner, 1_000);
}

/** Turns importing on, with or without the tasks that already match. */
export async function enableImport(
  db: Db,
  owner: string,
  existing: "include" | "future",
) {
  const { config } = readState(db, owner);
  if (!config) throw new Error("Nothing to turn on");
  const [me, map, open] = await Promise.all([
    todoAccount(owner),
    readMap(owner),
    openTodos(owner),
  ]);
  if (me.id !== config.account) throw new Error("Another account");
  const parents = new Set(open.map((task) => task.parent_id));
  const rows = new Map(
    taskRows(db, owner, config.account).map((row) => [row.taskId, row]),
  );
  for (const task of open) {
    const row = rows.get(task.id);
    const match = matchTask(task, config, map, parents.has(task.id));
    if (!match) continue;
    if (row && ["kept", "skipped", "done"].includes(row.status)) continue;
    writeTask(
      db,
      owner,
      row ?? newRow(config.account, task, match, "waiting"),
      { status: existing === "include" ? "waiting" : "ignored", retryAt: 0 },
    );
  }
  writeConfig(db, owner, { ...config, enabled: true });
  runner(owner).fullAt = 0;
  schedule(db, owner, 1_000);
}

/** Turns importing off at once, including anything about to be ticked off. */
export function disableImport(db: Db, owner: string) {
  const { config } = readState(db, owner);
  if (config) writeConfig(db, owner, { ...config, enabled: false });
  schedule(db, owner, null);
  runner(owner).controller?.abort();
}

export async function syncNow(db: Db, owner: string) {
  const next = await runImport(db, owner, true);
  schedule(db, owner, next);
  return next !== null;
}

/** Puts the owner's answer in Review to work. */
export function reviewTask(
  db: Db,
  owner: string,
  taskId: string,
  answer:
    | { action: "save"; decision: Decision }
    | { action: "retry" }
    | { action: "skip" },
) {
  const { config } = readState(db, owner);
  const [row] = config
    ? taskRows(db, owner, config.account, "taskId=?", taskId)
    : [];
  if (
    row?.status !== "review" &&
    !(row?.status === "skipped" && answer.action === "retry")
  )
    return false;
  if (answer.action === "skip")
    writeTask(db, owner, row, { status: "skipped", reason: null });
  else if (answer.action === "retry")
    writeTask(db, owner, row, {
      // What was saved stays saved, so only the failed step runs again.
      status:
        row.reason === "complete_failed"
          ? "completing"
          : row.reason === "save_failed"
            ? "importing"
            : "waiting",
      reason: null,
      attempts: 0,
      retryAt: 0,
      settleAt: 0,
    });
  else
    writeTask(db, owner, row, {
      status: "waiting",
      reason: null,
      decision: answer.decision,
      attempts: 0,
      retryAt: 0,
      settleAt: 0,
    });
  if (config!.enabled) schedule(db, owner, 500);
  return true;
}
