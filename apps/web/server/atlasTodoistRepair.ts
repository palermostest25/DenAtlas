import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { db as database } from "@karakeep/db";
import {
  changeItem,
  findByUrl,
  itemState,
  receiptEntries,
  undo,
} from "@karakeep/db/atlas";
import type { ItemState } from "@karakeep/db/atlas";
import { createCallerFactory } from "@karakeep/trpc";
import { buildImpersonatingAuthedContext } from "@karakeep/trpc/lib/impersonate";
import { appRouter } from "@karakeep/trpc/routers/_app";

import { cleanUrl, findLinks, linkUse } from "./atlasLinks";
import { planFor, startsWithAction } from "./atlasResolve";
import type { Plan, Written } from "./atlasResolve";
import { DONE_TODOS, todoComments, todoUrl } from "./atlasTodoist";
import { readState, saveResource, toolsFor } from "./atlasTodoistImport";
import type { Saved } from "./atlasTodoistImport";
import { configSchema, writtenIn } from "./atlasTodoistRules";

type Db = typeof database;

export type Issue =
  /** Nothing to open, only the words of the task. */
  | "no_link"
  /** A page of search results instead of what was looked for. */
  | "search"
  /** Characters at the end that don't belong to the address. */
  | "address"
  /** Named after what to do with it. */
  | "title"
  /** The same address is saved more than once. */
  | "duplicate"
  /** The finished to-do shows up next to it as well. */
  | "copy";

interface Stored {
  evidenceId: number;
  taskId: string;
  title: string;
  url: string | null;
  entity: string;
  kind: string;
  summary: string;
  why: string | null;
  text: string;
  done: boolean;
}

/** Every item that came from a to-do, by whichever way it got here. */
function stored(db: Db, owner: string, evidenceId?: number) {
  const rows = db.$client
    .prepare(
      `SELECT e.evidenceId,e.url,e.entity,r.why,r.raw text,r.source,r.externalId,
         coalesce(rec.title,e.title) title,coalesce(rec.kind,'') kind,
         coalesce(rec.summary,'') summary
       FROM atlasReceipts r
       JOIN atlasEvidence e ON e.receipt=r.id AND e.owner=r.owner
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE r.owner=? AND (r.source=? OR r.why LIKE 'From Todoist, task %')
         ${evidenceId ? "AND e.evidenceId=?" : ""}
         AND NOT EXISTS (
           SELECT 1 FROM atlasTodoistRepairs fixed
           WHERE fixed.owner=r.owner AND fixed.evidenceId=e.evidenceId AND fixed.undoneAt IS NULL)
       GROUP BY r.id HAVING e.evidenceId=min(e.evidenceId)
       ORDER BY r.createdAt DESC`,
    )
    .all(...[owner, DONE_TODOS, ...(evidenceId ? [evidenceId] : [])]) as (Omit<
    Stored,
    "taskId" | "done"
  > & {
    source: string;
    externalId: string | null;
  })[];
  return rows.flatMap(({ source, externalId, ...row }): Stored[] => {
    const done = source === DONE_TODOS;
    const taskId = done
      ? externalId
      : /^From Todoist, task (\w+)/.exec(row.why ?? "")?.[1];
    return taskId ? [{ ...row, taskId, done }] : [];
  });
}

function issuesOf(db: Db, owner: string, item: Stored, copy?: Stored) {
  const issues: Issue[] = [];
  const url = item.done ? null : item.url;
  const clean = url && cleanUrl(url);
  if (!clean) issues.push("no_link");
  else {
    if (linkUse(clean) === "search") issues.push("search");
    if (clean !== url) issues.push("address");
    const same = findByUrl(db.$client, owner, clean);
    if (same.some((other) => other.evidenceId !== item.evidenceId))
      issues.push("duplicate");
  }
  if (startsWithAction(item.title)) issues.push("title");
  if (copy && copy.entity !== item.entity) issues.push("copy");
  return issues;
}

/** What could be better about earlier imports. Changes nothing. */
export function listRepairs(db: Db, owner: string) {
  const all = stored(db, owner);
  const copies = new Map(
    all.filter((item) => item.done).map((item) => [item.taskId, item]),
  );
  const imported = new Set(
    all.filter((item) => !item.done).map((item) => item.taskId),
  );
  const items = all.flatMap((item) => {
    if (item.done && imported.has(item.taskId)) return [];
    const copy = item.done ? undefined : copies.get(item.taskId);
    const issues = issuesOf(db, owner, item, copy);
    // A finished to-do is meant to be context, so only offer real finds.
    if (
      !issues.length ||
      (item.done &&
        !startsWithAction(item.title) &&
        !findLinks(rebuild(item).description).length)
    )
      return [];
    return [
      {
        evidenceId: item.evidenceId,
        taskId: item.taskId,
        taskUrl: todoUrl(item.taskId),
        title: item.title,
        url: item.done ? null : item.url,
        note: item.why,
        done: item.done,
        issues,
      },
    ];
  });
  const changes = db.$client
    .prepare(
      `SELECT id,evidenceId,before,after,createdAt FROM atlasTodoistRepairs
       WHERE owner=? AND undoneAt IS NULL ORDER BY createdAt DESC LIMIT 200`,
    )
    .all(owner) as {
    id: string;
    evidenceId: number;
    before: string;
    after: string;
    createdAt: string;
  }[];
  return {
    items,
    changes: changes.map((change) => {
      const [before] = (JSON.parse(change.before) as Change).items;
      const [after] = (JSON.parse(change.after) as Change).items;
      const brief = ({ state }: Change["items"][number]) => ({
        title: state.record?.title ?? state.title,
        url: state.url,
      });
      return {
        id: change.id,
        createdAt: change.createdAt,
        before: brief(before),
        after: brief(after),
      };
    }),
  };
}

const LINE_FROM_US =
  /^(From Todoist, task \w+\.?.*|To-do ticked off in Todoist on .*|Project: .*|Labels: .*)$/;

/** Puts the task back together from what was saved about it. */
export function rebuild(item: {
  url: string | null;
  why: string | null;
  text: string;
  done: boolean;
}): Written {
  const seen = new Set<string>();
  const comments: Written["comments"] = [];
  const lines: string[] = [];
  const known = item.text;
  const words = [
    ...item.text.split("\n"),
    // Words in the reason that the text doesn't have were said by the owner.
    ...(item.why ?? "").split("\n").map((line) => {
      const own = line.replace(/^From Todoist, task \w+\.?\s*/, "");
      return own && !known.includes(own) && !/\]\(https?:|^\S+$/.test(own)
        ? `Comment — ${own}`
        : own;
    }),
  ];
  for (const raw of words) {
    let line = raw.trim();
    if (item.done)
      line = line
        .replace(/^https:\/\/app\.todoist\.com\/app\/task\/\S+\s*/, "")
        // Links in finished to-dos were saved without this.
        .replace(/(^|\s)((?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*)/gi, "$1https://$2");
    const key = line.replace(/^Comment — /, "");
    if (!line || LINE_FROM_US.test(line) || seen.has(key)) continue;
    seen.add(key);
    if (line.startsWith("Comment — ")) comments.push({ text: key });
    else lines.push(line);
  }
  const isLink = (line: string) => /^(\[[^\]]*\]\()?https?:\/\/\S+$/.test(line);
  const title = lines.findIndex(
    (line) => !isLink(line) && !/^\[[^\]]+\]\(https?:\/\/[^\s]+\)?$/.test(line),
  );
  return {
    title: lines[title] ?? "",
    description: lines.filter((_, index) => index !== title).join("\n"),
    comments,
  };
}

/** Works out one repair. Looks things up, but changes nothing. */
export async function planRepair(
  db: Db,
  owner: string,
  evidenceId: number,
): Promise<Plan | null> {
  const [item] = stored(db, owner, evidenceId);
  if (!item) return null;
  const written = rebuild(item);
  if (!written.comments.length)
    // Comments are still there after a task is done, unless it was deleted.
    written.comments = writtenIn(
      { id: item.taskId, content: "" },
      await todoComments(owner, item.taskId).catch(() => []),
    ).comments;
  const config =
    readState(db, owner).config ?? configSchema.parse({ rules: [] });
  const plan = await planFor(
    written,
    toolsFor(db, owner, config, AbortSignal.timeout(100_000)),
  );
  // The item itself doesn't count as being saved already.
  for (const resource of plan.resources)
    if (resource.existing?.evidenceId === evidenceId) delete resource.existing;
  return plan;
}

export const repairSchema = z.strictObject({
  evidenceId: z.number().int().positive(),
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
    .max(64),
});

interface Change {
  items: { evidenceId: number; state: ItemState }[];
  created: Saved[];
}

const TASK_LIKE = /\b(todoist|to-?do|task|reminder|capture[ds]?)\b/i;

/**
 * Repairs one item in place. The first link becomes the item's own, any others
 * are saved next to it, and the finished to-do joins the same item.
 */
export async function applyRepair(
  db: Db,
  owner: string,
  { evidenceId, resources }: z.infer<typeof repairSchema>,
) {
  const [item] = stored(db, owner, evidenceId);
  const state = item && itemState(db.$client, owner, evidenceId);
  if (!state) return null;
  const before: Change = { items: [{ evidenceId, state }], created: [] };
  const created: Saved[] = [];

  const [main, ...more] = resources;
  const url = main && cleanUrl(main.url);
  if (main && !url) return null;
  for (const resource of more) {
    const saved = await saveResource(
      db,
      owner,
      { ...resource, how: "chosen" },
      { listId: "", tags: [] },
    );
    if (saved.created) created.push(saved);
  }
  if (main && url) {
    const { record } = state;
    const old = record?.summary ?? "";
    const tags = [...(record?.tags ?? []), ...main.tags].filter(
      (tag) => tag !== "task",
    );
    const facts: Record<string, string> = {
      ...record?.facts,
      url,
      host: new URL(url).hostname,
    };
    delete facts.status;
    const news = main.note
      .split("\n")
      .filter((line) => line.trim() && !state.why?.includes(line.trim()));
    changeItem(db.$client, owner, evidenceId, {
      url,
      title: main.title,
      why: [state.why, ...news].filter(Boolean).join("\n") || null,
      record: {
        ...record,
        title: main.title,
        kind:
          record?.kind && record.kind !== "task"
            ? record.kind
            : tags.includes("tool")
              ? "tool"
              : "link",
        summary: main.description || (TASK_LIKE.test(old) ? "" : old),
        tags: [...new Set(tags)],
        facts,
        // The owner confirmed it, so the organiser leaves it as it is.
        status: "edited",
      },
    });
  }
  const now = itemState(db.$client, owner, evidenceId)!;
  const copy = item.done
    ? undefined
    : stored(db, owner).find(
        (other) => other.done && other.taskId === item.taskId,
      );
  const copyState =
    copy && now.url && itemState(db.$client, owner, copy.evidenceId);
  if (copyState) {
    before.items.push({ evidenceId: copy.evidenceId, state: copyState });
    // Search shows items with the same address as one.
    changeItem(db.$client, owner, copy.evidenceId, {
      url: now.url,
      entity: now.entity,
      title: now.title,
      record: { ...copyState.record, ...now.record, status: "edited" },
    });
  }
  const after: Change = {
    items: before.items.map(({ evidenceId: id }) => ({
      evidenceId: id,
      state: itemState(db.$client, owner, id)!,
    })),
    created,
  };
  const id = randomUUID();
  db.$client
    .prepare(
      `INSERT INTO atlasTodoistRepairs(id,owner,evidenceId,before,after,createdAt)
       VALUES (?,?,?,?,?,?)`,
    )
    .run(
      id,
      owner,
      evidenceId,
      JSON.stringify(before),
      JSON.stringify(after),
      new Date().toISOString(),
    );
  return id;
}

/** Puts everything back, unless it was edited after the repair. */
export async function undoRepair(
  db: Db,
  owner: string,
  id: string,
): Promise<"undone" | "edited" | "gone"> {
  const row = db.$client
    .prepare(
      "SELECT before,after FROM atlasTodoistRepairs WHERE owner=? AND id=? AND undoneAt IS NULL",
    )
    .get(owner, id) as { before: string; after: string } | undefined;
  if (!row) return "gone";
  const before = JSON.parse(row.before) as Change;
  const after = JSON.parse(row.after) as Change;
  for (const { evidenceId, state } of after.items) {
    const now = itemState(db.$client, owner, evidenceId);
    if (now && JSON.stringify(now) !== JSON.stringify(state)) return "edited";
  }
  for (const { evidenceId, state } of before.items)
    changeItem(db.$client, owner, evidenceId, state);
  if (after.created.length) {
    const api = createCallerFactory(appRouter)(
      await buildImpersonatingAuthedContext(owner, db),
    );
    for (const { bookmarkId } of after.created) {
      if (!bookmarkId) continue;
      await api.bookmarks.deleteBookmark({ bookmarkId }).catch(() => null);
      const receipt = db.$client
        .prepare("SELECT id FROM atlasReceipts WHERE owner=? AND externalId=?")
        .get(owner, `karakeep:${bookmarkId}`) as { id: string } | undefined;
      if (receipt && receiptEntries(db.$client, owner, receipt.id))
        undo(db.$client, owner, receipt.id);
    }
  }
  db.$client
    .prepare("UPDATE atlasTodoistRepairs SET undoneAt=? WHERE owner=? AND id=?")
    .run(new Date().toISOString(), owner, id);
  return "undone";
}
