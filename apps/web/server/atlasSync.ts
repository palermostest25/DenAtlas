import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type Database from "better-sqlite3";

import {
  markMissing,
  syncCapture,
  syncKarakeepBookmarks,
  undo,
} from "@karakeep/db/atlas";
import { recordSync } from "@karakeep/db/atlasCount";
import { refreshItems } from "@karakeep/db/atlasItems";
import logger from "@karakeep/shared/logger";

import { startLibrarian } from "./atlasLibrarian";
import { isSlot } from "./atlasModels";
import { readSource, routing, settings } from "./atlasSetup";
import type { Provider } from "./atlasSetup";
import { enrichRepos, saveRepoInfo } from "./atlasRepos";
import { starSaved } from "./atlasStars";
import { DONE_TODOS, doneTodos } from "./atlasTodoist";

type Connection = Pick<Database.Database, "prepare" | "exec">;

export interface SourceSyncResult {
  name: string;
  status: "ok" | "error";
  total: number;
  added: number;
  updated: number;
}

export interface SyncState {
  running: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  intervalHours: number;
  results: SourceSyncResult[];
}

interface SchedulerEntry {
  state: SyncState;
  timer: ReturnType<typeof setInterval> | null;
  timerHours: number;
}

const syncRegistry: Map<string, SchedulerEntry> = ((
  globalThis as { __atlasAutoSync?: Map<string, SchedulerEntry> }
).__atlasAutoSync ??= new Map());

type SourceItem = Awaited<ReturnType<typeof readSource>>[number] & {
  /** When it happened, if that isn't now. */
  savedAt?: string;
};

function entryFor(owner: string, intervalHours: number): SchedulerEntry {
  let entry = syncRegistry.get(owner);
  if (!entry) {
    entry = {
      state: {
        running: false,
        lastRunAt: null,
        nextRunAt: null,
        intervalHours,
        results: [],
      },
      timer: null,
      timerHours: 0,
    };
    syncRegistry.set(owner, entry);
  }
  entry.state.intervalHours = intervalHours;
  return entry;
}

function connectorRequestId(source: string, externalId: string, text: string) {
  const hash = createHash("sha256")
    .update(JSON.stringify([source, externalId, text]))
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** What stays the same when a container is replaced by a newer one. */
function serviceKey(text: string) {
  const lines = text.split("\n");
  const labels = lines.filter((line) =>
    /^(Project|Service|Arcane host): /.test(line),
  );
  if (!labels.some((line) => line.startsWith("Service: ")))
    labels.push(lines[0].replace(/https?:\/\/\S+/g, "").trim());
  return labels.join("\n");
}

/**
 * Finds the copies left behind by containers that have since been replaced,
 * from when each container was known by an id that changed on every update.
 */
function replacedIds(db: Connection, owner: string, items: SourceItem[]) {
  const live = new Set(items.flatMap((item) => [item.externalId, item.was]));
  const byService = new Map<string, string>();
  const groups = new Set<string>();
  for (const item of items) {
    if (!item.was) continue;
    const key = serviceKey(item.text);
    if (!byService.has(key)) byService.set(key, item.externalId);
    groups.add(item.was.slice(0, item.was.lastIndexOf(":")));
  }
  const replaced = new Map<string, string[]>();
  for (const group of groups) {
    const saved = db
      .prepare(
        `SELECT DISTINCT externalId,raw FROM atlasReceipts
         WHERE owner=? AND externalId>? AND externalId<? AND source=?`,
      )
      .all(owner, `${group}:`, `${group};`, items[0].source) as {
      externalId: string;
      raw: string;
    }[];
    for (const { externalId, raw } of saved) {
      const current = byService.get(serviceKey(raw));
      if (live.has(externalId) || !current) continue;
      const ids = replaced.get(current) ?? [];
      if (!ids.includes(externalId))
        replaced.set(current, [...ids, externalId]);
    }
  }
  return replaced;
}

// How long something has to be gone before it counts as removed. Arcane knows
// for sure, while a device can be asleep or a web page slow to answer.
const REMOVED_AFTER_HOURS: Partial<Record<Provider, number>> = {
  arcane: 0,
  proxmox: 24,
  truenas: 24,
  network: 24,
};
const missingSince: Map<string, number> = ((
  globalThis as { __atlasMissing?: Map<string, number> }
).__atlasMissing ??= new Map());

/** Notes which services are gone, so they don't look as if they still run. */
function markRemoved(
  db: Connection,
  owner: string,
  items: SourceItem[],
  now: number,
) {
  const source = items[0]?.source;
  const provider = source?.split(":")[0] as Provider;
  const hours = REMOVED_AFTER_HOURS[provider];
  if (hours === undefined) return 0;
  // Arcane's items are grouped by host too, and a host can be unreachable.
  const group = (externalId: string) =>
    externalId.slice(
      0,
      provider === "arcane"
        ? externalId.lastIndexOf(":")
        : externalId.indexOf(":"),
    );
  const live = new Set(items.flatMap((item) => [item.externalId, item.was]));
  // A part of the service that reported nothing at all may just have failed.
  const groups = new Set(items.map((item) => group(item.externalId)));
  const saved = db
    .prepare(
      "SELECT DISTINCT externalId FROM atlasReceipts WHERE owner=? AND source=? AND externalId IS NOT NULL",
    )
    .all(owner, source) as { externalId: string }[];
  let marked = 0;
  for (const { externalId } of saved) {
    const key = JSON.stringify([owner, source, externalId]);
    if (live.has(externalId)) {
      missingSince.delete(key);
      continue;
    }
    if (!groups.has(group(externalId))) continue;
    const since = missingSince.get(key) ?? now;
    missingSince.set(key, since);
    if (now - since < hours * 3600_000) continue;
    const date = new Date(since).toISOString();
    if (markMissing(db, owner, source, externalId, date)) marked++;
  }
  return marked;
}

/** Saves what a service reports now, updating the items it reported before. */
export async function saveItems(
  db: Connection,
  owner: string,
  items: SourceItem[],
  now = Date.now(),
) {
  const replaced = replacedIds(db, owner, items);
  const counts = { total: items.length, added: 0, updated: 0 };
  for (const { was, savedAt, repo, ...item } of items) {
    try {
      if (repo) saveRepoInfo(db, owner, item.externalId.split(":")[1], repo);
      const result = syncCapture(
        db,
        owner,
        {
          ...item,
          requestId: connectorRequestId(
            item.source,
            item.externalId,
            item.text,
          ),
        },
        [...(was ? [was] : []), ...(replaced.get(item.externalId) ?? [])],
        savedAt,
      );
      if (result === "unchanged") continue;
      counts[result]++;
      // The database blocks, so let other requests in between changes.
      await setImmediate();
    } catch {
      // Skip items that fail validation (e.g. embedded credentials) without failing the whole sync.
    }
  }
  counts.updated += markRemoved(db, owner, items, now);
  return counts;
}

// How far back each sync looks, once everything before has been saved.
const RECENTLY_DONE = 90 * 24 * 3600_000;

/** Saves what the owner has ticked off. Open to-dos are only looked up live. */
async function saveDoneTodos(
  db: Connection,
  owner: string,
  signal: AbortSignal,
) {
  const saved = db
    .prepare(
      `SELECT r.id,r.externalId,
        r.why IS NOT NULL OR EXISTS (
          SELECT 1 FROM atlasEvidence e
          JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
          WHERE e.owner=r.owner AND e.receipt=r.id AND rec.status='edited'
        ) edited
       FROM atlasReceipts r WHERE r.owner=? AND r.source=?`,
    )
    .all(owner, DONE_TODOS) as {
    id: string;
    externalId: string;
    edited: number;
  }[];
  const { items, open } = await doneTodos(
    owner,
    saved.length ? Date.now() - RECENTLY_DONE : null,
    signal,
  );
  // What a task was about says more than the task, once that is saved.
  const imported = new Set(
    (
      db
        .prepare(
          "SELECT taskId FROM atlasTodoistTasks WHERE owner=? AND saved!='[]'",
        )
        .all(owner) as { taskId: string }[]
    ).map(({ taskId }) => taskId),
  );
  const counts = await saveItems(
    db,
    owner,
    items.filter((item) => !imported.has(item.externalId)),
  );
  // One that was put back isn't done after all. The owner's own words stay.
  for (const { id, externalId, edited } of saved)
    if (open.has(externalId) && !edited && undo(db, owner, id))
      counts.updated++;
  return counts;
}

export async function importSingleSource(
  db: Connection,
  owner: string,
  name: Provider,
  signal: AbortSignal,
) {
  const value = settings(owner)[name];
  if (!value || isSlot(name)) throw Error("Connection not found");
  const { prefs } = routing(owner);
  try {
    if (name === "todoist") {
      const counts = await saveDoneTodos(db, owner, signal);
      noteCoverage(db, owner, name, []);
      return counts;
    }
    const items = await readSource(name, value, signal, prefs.probeWebUi);
    const counts = await saveItems(db, owner, items);
    noteCoverage(db, owner, name, items);
    return counts;
  } catch (error) {
    // What it reported before stays, only marked as old.
    const source = `${name}:primary`;
    const scopes = db
      .prepare(
        "SELECT scope,label FROM atlasSyncs WHERE owner=? AND (scope=? OR scope GLOB ?)",
      )
      .all(owner, source, `${source}/*`) as { scope: string; label: string }[];
    for (const { scope, label } of scopes)
      recordSync(db, owner, scope, label, { problem: "unreachable" });
    throw error;
  }
}

/** Notes what was read just now. Arcane speaks for each of its hosts. */
function noteCoverage(
  db: Connection,
  owner: string,
  name: Provider,
  items: SourceItem[],
) {
  const source = `${name}:primary`;
  const read =
    name === "arcane"
      ? items
          .filter((item) => item.externalId.startsWith("agent:"))
          .map((item) => ({
            scope: `${source}/${item.externalId.slice("agent:".length)}`,
            label: item.text
              .split("\n")[0]
              .replace(/https?:\/\/\S+/, "")
              .trim(),
            problem: /^Disconnected$/m.test(item.text) ? "offline" : null,
          }))
      : [{ scope: source, label: name, problem: null }];
  for (const { scope, label, problem } of read)
    recordSync(db, owner, scope, label || name, { problem });
  // For a service connected long ago, what came in the first hour was there
  // already. Whatever turned up later was deployed since.
  db.prepare(
    `UPDATE atlasSyncs SET firstOkAt=min(firstOkAt,coalesce((
       SELECT strftime('%Y-%m-%dT%H:%M:%fZ',min(createdAt),'+1 hour') FROM atlasReceipts
       WHERE owner=atlasSyncs.owner AND source=?),firstOkAt))
     WHERE owner=? AND firstOkAt=okAt AND (scope=? OR scope GLOB ?)`,
  ).run(source, owner, source, `${source}/*`);
}

export async function syncAllSources(
  db: Connection,
  owner: string,
  signal?: AbortSignal,
) {
  const { targets, prefs } = routing(owner);
  const entry = entryFor(owner, prefs.syncHours);
  if (entry.state.running) return entry.state;

  entry.state.running = true;
  const results: SourceSyncResult[] = [];
  let totalChanged = 0;

  try {
    const bm = syncKarakeepBookmarks(db, owner);
    if (bm.total > 0) {
      results.push({
        name: "bookmarks",
        status: "ok",
        total: bm.total,
        added: bm.added,
        updated: 0,
      });
      totalChanged += bm.added;
    }

    const saved = settings(owner);
    const names = (Object.keys(saved) as Provider[]).filter(
      (name) => !isSlot(name),
    );
    for (const name of names) {
      if (signal?.aborted) break;
      try {
        const opSignal = signal
          ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
          : AbortSignal.timeout(120000);
        const res = await importSingleSource(db, owner, name, opSignal);
        results.push({
          name,
          status: "ok",
          ...res,
        });
        totalChanged += res.added + res.updated;
      } catch {
        results.push({ name, status: "error", total: 0, added: 0, updated: 0 });
      }
    }

    void starSaved(db, owner);
    void enrichRepos(db, owner);

    entry.state.results = results;
    entry.state.lastRunAt = new Date().toISOString();
    entry.state.nextRunAt =
      prefs.syncHours > 0
        ? new Date(Date.now() + prefs.syncHours * 3600_000).toISOString()
        : null;

    if (totalChanged > 0 && prefs.ingest && targets.length) {
      startLibrarian(db, owner, targets, prefs, "organize");
    }
  } finally {
    entry.state.running = false;
  }

  return entry.state;
}

export function ensureAutoSync(db: Connection, owner: string) {
  const { prefs } = routing(owner);
  const hours = prefs.syncHours;
  const entry = entryFor(owner, hours);
  const saved = settings(owner);
  const hasConnectors = (Object.keys(saved) as Provider[]).some(
    (name) => !isSlot(name),
  );

  if (!hours || !hasConnectors) {
    if (entry.timer) {
      clearInterval(entry.timer);
      entry.timer = null;
      entry.timerHours = 0;
    }
    entry.state.nextRunAt = null;
    return entry.state;
  }

  if (entry.timer && entry.timerHours === hours) {
    return entry.state;
  }
  if (entry.timer) clearInterval(entry.timer);

  const ms = hours * 3600_000;
  entry.timerHours = hours;
  entry.state.nextRunAt = new Date(Date.now() + ms).toISOString();
  entry.timer = setInterval(() => {
    void syncAllSources(db, owner);
  }, ms);
  entry.timer.unref();
  return entry.state;
}

/** Works out what each copy is after an update, without holding others up. */
async function catchUp(db: Connection, owner: string) {
  try {
    while (refreshItems(db, owner, 200)) await setImmediate();
  } catch (error) {
    // The next change picks up where this stopped.
    logger.warn(`[atlas] Looking through saved items stopped: ${error}`);
  }
}

export function syncStatus(db: Connection, owner: string): SyncState {
  return ensureAutoSync(db, owner);
}

export function bootstrapAutoSync(db: Connection) {
  const g = globalThis as { __atlasAutoSyncBootstrapped?: boolean };
  if (g.__atlasAutoSyncBootstrapped) return;
  g.__atlasAutoSyncBootstrapped = true;
  try {
    const owners = db
      .prepare("SELECT DISTINCT owner FROM atlasMembers WHERE stale=1")
      .all() as { owner: string }[];
    for (const { owner } of owners) void catchUp(db, owner);
    const admins = db
      .prepare("SELECT id FROM user WHERE role = 'admin'")
      .all() as { id: string }[];
    for (const admin of admins) {
      try {
        const { intervalHours } = ensureAutoSync(db, admin.id);
        // Until something was read, nothing can be said about what runs.
        const read = db
          .prepare("SELECT 1 FROM atlasSyncs WHERE owner=? LIMIT 1")
          .get(admin.id);
        if (intervalHours && !read)
          setTimeout(() => void syncAllSources(db, admin.id), 60_000).unref();
      } catch {
        // Ignore users without initialized settings
      }
    }
  } catch {
    // Database may not be migrated yet during build/test
    g.__atlasAutoSyncBootstrapped = false;
  }
}
