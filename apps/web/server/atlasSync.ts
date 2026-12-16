import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

import { capture, syncKarakeepBookmarks } from "@karakeep/db/atlas";

import { startLibrarian } from "./atlasLibrarian";
import { isSlot } from "./atlasModels";
import { readSource, routing, settings } from "./atlasSetup";
import type { Provider } from "./atlasSetup";

type Connection = Pick<Database.Database, "prepare" | "exec">;

export interface SourceSyncResult {
  name: string;
  status: "ok" | "error";
  total: number;
  added: number;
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

export async function importSingleSource(
  db: Connection,
  owner: string,
  name: Provider,
  signal: AbortSignal,
) {
  const value = settings(owner)[name];
  if (!value || isSlot(name)) throw Error("Connection not found");
  const { prefs } = routing(owner);
  const items = await readSource(name, value, signal, prefs.probeWebUi);
  let added = 0;
  for (const item of items) {
    const requestId = connectorRequestId(
      item.source,
      item.externalId,
      item.text,
    );
    const exists = db
      .prepare("SELECT 1 FROM atlasReceipts WHERE owner=? AND requestId=?")
      .get(owner, requestId);
    if (exists) continue;
    try {
      capture(db, owner, { ...item, requestId });
      added++;
    } catch {
      // Skip items that fail validation (e.g. embedded credentials) without failing the whole sync.
    }
  }
  return { total: items.length, added };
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
  let totalAdded = 0;

  try {
    const bm = syncKarakeepBookmarks(db, owner);
    if (bm.total > 0) {
      results.push({
        name: "bookmarks",
        status: "ok",
        total: bm.total,
        added: bm.added,
      });
      totalAdded += bm.added;
    }

    const saved = settings(owner);
    const names = (Object.keys(saved) as Provider[]).filter((n) => !isSlot(n));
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
          total: res.total,
          added: res.added,
        });
        totalAdded += res.added;
      } catch {
        results.push({ name, status: "error", total: 0, added: 0 });
      }
    }

    entry.state.results = results;
    entry.state.lastRunAt = new Date().toISOString();
    entry.state.nextRunAt =
      prefs.syncHours > 0
        ? new Date(Date.now() + prefs.syncHours * 3600_000).toISOString()
        : null;

    if (totalAdded > 0 && prefs.ingest && targets.length) {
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
    (n) => !isSlot(n),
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

export function syncStatus(db: Connection, owner: string): SyncState {
  return ensureAutoSync(db, owner);
}

export function bootstrapAutoSync(db: Connection) {
  const g = globalThis as { __atlasAutoSyncBootstrapped?: boolean };
  if (g.__atlasAutoSyncBootstrapped) return;
  g.__atlasAutoSyncBootstrapped = true;
  try {
    const admins = db
      .prepare("SELECT id FROM user WHERE role = 'admin'")
      .all() as { id: string }[];
    for (const admin of admins) {
      try {
        ensureAutoSync(db, admin.id);
      } catch {
        // Ignore users without initialized settings
      }
    }
  } catch {
    // Database may not be migrated yet during build/test
    g.__atlasAutoSyncBootstrapped = false;
  }
}
