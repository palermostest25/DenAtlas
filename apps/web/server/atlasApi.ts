import { createHash } from "node:crypto";
import {
  buildEvidencePayload,
  expandQuery,
  planQuery,
  summarize,
} from "@/server/atlasAssistant";
import type {
  QueryPlan,
  RichCitation,
  TodoPlan,
} from "@/server/atlasAssistant";
import {
  structureCapture,
  structureSingleEvidence,
} from "@/server/atlasIngest";
import {
  answerCount,
  askCount,
  contextSchema,
  converse,
  itemDetail,
  markItem,
  markSchema,
  organise,
  organiseSchema,
  organisationView,
  reopenCount,
  suggestOpinion,
} from "@/server/atlasConverse";
import type { Asker } from "@/server/atlasConverse";
import {
  librarianStatus,
  startLibrarian,
  stopLibrarian,
} from "@/server/atlasLibrarian";
import { route, sensitive } from "@/server/atlasModels";
import type { Options } from "@/server/atlasModels";
import { planSchema } from "@/server/atlasQuestions";
import {
  isAllowedOrigin,
  routing,
  saveOrganizeInstructions,
} from "@/server/atlasSetup";
import { ensureAutoSync, syncAllSources, syncStatus } from "@/server/atlasSync";
import {
  addTodo,
  completeTodo,
  editTodo,
  findTodos,
  searchTodos,
  todoFields,
  TodoistError,
  todoistConnected,
  todoRecord,
} from "@/server/atlasTodoist";
import { z } from "zod";

import {
  clearConversation,
  conversation,
  rememberTurn,
} from "@karakeep/db/assistant";
import {
  ATLAS_KINDS,
  capture,
  CaptureError,
  databaseCatalog,
  getEvidenceById,
  history,
  normalizeTag,
  queryDatabase,
  receiptEntries,
  recall,
  saveStructure,
  syncKarakeepBookmarks,
  undo,
  unindexedEvidence,
} from "@karakeep/db/atlas";
import type { AtlasRecord, AtlasStatus } from "@karakeep/db/atlas";
import type { Share } from "@karakeep/db/atlasItems";
import { dressRecords, possibleInstances } from "@karakeep/db/atlasProjects";
import type { ItemRecord } from "@karakeep/db/atlasProjects";
import {
  ConflictError,
  NoSuchItemError,
  OPINION_FILTERS,
} from "@karakeep/db/atlasStatements";
import serverConfig from "@karakeep/shared/config";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";
import { apiKeyScopesGrantScope } from "@karakeep/shared/types/apiKeys";
import type { Context } from "@karakeep/trpc";

const input = z.strictObject({
  requestId: z.uuid(),
  text: z.string().max(32000),
  why: z.string().trim().max(2000).optional(),
  source: z.string().trim().min(1).max(128).optional(),
  externalId: z.string().min(1).max(512).optional(),
  account: z.string().trim().min(1).max(128).optional(),
  organize: z.boolean().optional(),
});

const patchSchema = z.strictObject({
  evidenceId: z.number().int().positive(),
  kind: z.enum(ATLAS_KINDS).optional(),
  title: z.string().trim().min(1).max(160).optional(),
  summary: z.string().trim().max(600).optional(),
  tags: z.array(z.string().trim().max(40)).max(12).optional(),
  keywords: z.string().trim().max(400).optional(),
  facts: z.record(z.string().max(40), z.string().max(200)).optional(),
});

const VALID_SORTS = new Set([
  "relevance",
  "newest",
  "oldest",
  "title",
  "observations",
]);
// Connected infrastructure and task sources stay out of AI answers unless the
// owner picks the "all" scope. Personal bookmarks and notes are included.
const INFRA_SOURCE =
  /^(github|gitlab|gitea|arcane|proxmox|truenas|network|homeassistant|paperless|json|todoist):/;

/** Whether the owner's AI settings allow this record to reach an AI service. */
export function visibleToAi(item: AtlasRecord, scope: Options["scope"]) {
  if (scope !== "all" && item.receiptId && INFRA_SOURCE.test(item.source))
    return false;
  if (scope === "manual" && !item.receiptId) return false;
  return !sensitive(JSON.stringify(item));
}

const importItem = z.strictObject({
  url: z.string().max(4000).optional(),
  title: z.string().max(500).default(""),
  notes: z.string().max(4000).optional(),
  tags: z.array(z.string().max(80)).max(30).default([]),
  folders: z.array(z.string().max(120)).max(12).default([]),
  addedAt: z.number().optional(),
});
const importSchema = z.strictObject({
  source: z.string().trim().min(1).max(40),
  items: z.array(importItem).min(1).max(250),
});

// Browser root folders carry no meaning, so they never become tags.
const GENERIC_FOLDERS = new Set([
  "bookmarks",
  "bookmarks-bar",
  "bookmarks-toolbar",
  "bookmarks-menu",
  "bookmark-bar",
  "other-bookmarks",
  "mobile-bookmarks",
  "favorites",
  "favourites",
  "favorites-bar",
  "toolbar",
  "menu",
  "unfiled",
  "imported",
  "imported-from-firefox",
  "imported-from-chrome",
  "imported-from-safari",
  "reading-list",
  "unsorted",
]);

export function importRequestId(parts: string[]) {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-8" +
    h.slice(13, 16) +
    "-a" +
    h.slice(17, 20) +
    "-" +
    h.slice(20, 32)
  );
}

const todoPatch = todoFields
  .omit({ project: true })
  .partial()
  .extend({
    id: z.string().regex(/^[\w-]{1,64}$/),
    done: z.boolean().optional(),
  });

/** Reads or changes the owner's Todoist list. */
async function handleTodos(
  owner: string,
  method: string,
  params: URLSearchParams,
  body: unknown,
) {
  try {
    if (method === "GET") {
      const search = params.get("q")?.slice(0, 200);
      const filter = params.get("filter")?.slice(0, 500);
      const { todos, more } = search
        ? {
            todos: (await searchTodos(owner, search)).map(({ todo }) => todo),
            more: false,
          }
        : await findTodos(owner, filter);
      return reply({ todos: todos.map(todoRecord), more });
    }
    if (method === "POST") {
      const todo = await addTodo(owner, todoFields.parse(body));
      return reply({ todo: todoRecord(todo) }, 201);
    }
    if (method !== "PATCH") return reply({}, 405);
    const { id, done, ...fields } = todoPatch.parse(body);
    const todo = Object.values(fields).some((value) => value !== undefined)
      ? todoRecord(await editTodo(owner, id, fields))
      : undefined;
    if (done !== undefined) await completeTodo(owner, id, done);
    return reply({ todo, done });
  } catch (error) {
    if (error instanceof TodoistError)
      return reply({ error: error.message }, 502);
    if (error instanceof z.ZodError)
      return reply({ error: "Invalid to-do." }, 400);
    throw error;
  }
}

/**
 * Does what the owner told the Ask box to do with their to-do list. The plan
 * comes from their own words only, never from saved content.
 */
async function changeTodos(owner: string, plan: TodoPlan, question: string) {
  if (plan.action === "add") {
    const todo = await addTodo(owner, {
      title: plan.text || question,
      due: plan.due,
      project: plan.project || undefined,
    });
    return { todo: "added", records: [todoRecord(todo)] };
  }
  const matches = await searchTodos(owner, plan.text);
  const exact = matches.filter((match) => match.exact);
  if (exact.length === 1) {
    await completeTodo(owner, exact[0].todo.id);
    return { todo: "completed", records: [todoRecord(exact[0].todo)] };
  }
  const options = exact.length ? exact : matches;
  return {
    todo: options.length ? "unclear" : "not_found",
    records: options.slice(0, 10).map(({ todo }) => todoRecord(todo)),
  };
}

/** To-dos the owner asked the Ask box to show. */
async function planTodos(owner: string, plan: TodoPlan) {
  try {
    return await findTodos(owner, plan.filter);
  } catch (error) {
    // The AI writes the filter, so it can be one Todoist doesn't accept.
    if (!(error instanceof TodoistError) || !plan.filter) throw error;
    const words = plan.text || plan.filter.replace(/search:/g, " ");
    const found = await searchTodos(owner, words);
    return { todos: found.map(({ todo }) => todo), more: false };
  }
}

// How much an answer that lists or counts things can draw on, its length, and
// the seconds it can take.
const LIST_SIZE = 100;
const LIST_TOKENS = 2000;
const LIST_TIMEOUT = 45;

const VALID_STATUSES = new Set(["raw", "indexed", "edited", "local", "failed"]);

function reply(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function listParam(params: URLSearchParams, name: string, max = 10) {
  return params
    .getAll(name)
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, max);
}

function toRichCitation(item: ItemRecord, compactId = false): RichCitation {
  return {
    id: compactId && item.receiptId ? item.receiptId + ":" + item.id : item.id,
    title: item.title.slice(0, 160),
    text: item.text.slice(0, compactId ? 600 : 800),
    why: item.why?.slice(0, 300) ?? null,
    source: item.source,
    url: item.url,
    createdAt: item.createdAt,
    kind: item.kind,
    summary: item.summary.slice(0, 400) || undefined,
    tags: item.tags.length ? item.tags.slice(0, 10) : undefined,
    facts: Object.keys(item.facts).length ? item.facts : undefined,
    opinion:
      item.verdict || item.words?.length
        ? {
            verdict: item.verdict ?? null,
            words: (item.words ?? [])
              .slice(0, 3)
              .map((words) => words.slice(0, 300)),
          }
        : undefined,
  };
}

const RECOMMENDING =
  /\b(?:recommend|suggest|should i (?:use|try|get|pick|install)|what (?:can|could|should) i (?:use|try)|(?:best|good) .+ (?:for|to))\b/i;
const ANY_OPINION =
  /\b(?:include|show) every ?thing\b|\bignor\w+ (?:my )?(?:preferences|ratings|opinions)\b/i;

/** Puts favourites first and leaves out what they disliked, if it's advice. */
function byLiking(records: ItemRecord[], question: string) {
  if (!RECOMMENDING.test(question) || ANY_OPINION.test(question))
    return records;
  const rank = (record: ItemRecord) =>
    ["meh", null, "like", "love"].indexOf(
      record.verdict === "mixed" ? null : (record.verdict ?? null),
    );
  return records
    .filter((record) => record.verdict !== "dislike")
    .sort((a, b) => rank(b) - rank(a));
}

function safeJson(text: string | null | undefined): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return undefined;
  }
}

/** Serves one Atlas request for an already authenticated caller. */
export async function handleAtlasRequest(
  request: Request,
  { auth, user, db }: Context,
  /** What the caller may see of connected services. The owner sees it all. */
  share: Share = "all",
) {
  if (
    !user ||
    !auth ||
    (request.headers.has("authorization") && auth.type !== "apiKey")
  )
    return reply({ error: "Sign in again." }, 401);
  const url = new URL(request.url);
  const read = request.method === "GET";
  const home = url.searchParams.has("ask");
  const organizeAction = url.searchParams.has("organize");
  const wantCatalog = url.searchParams.has("catalog");
  const librarian = url.searchParams.has("librarian");
  const todoAction = url.searchParams.has("todos");
  const importAction = url.searchParams.has("import");
  if (importAction && auth.type !== "session")
    return reply({ error: "Session required." }, 403);
  const count = url.searchParams.get("count");
  const itemId = url.searchParams.get("item");
  const marking = url.searchParams.has("mark");
  const organisation = url.searchParams.has("organisation");
  if (
    ((home && read) || organizeAction || librarian || todoAction) &&
    user.role !== "admin"
  )
    return reply({}, 403);
  const asker: Asker = {
    db: db.$client,
    owner: user.id,
    share,
    frozen: !!getReadOnlyModeError(serverConfig),
  };
  const assistant = url.searchParams.has("conversation");
  if (assistant && auth.type !== "session")
    return reply({ error: "Session required." }, 403);
  if (
    auth.type === "apiKey" &&
    !apiKeyScopesGrantScope(
      auth.scopes,
      read ? "atlas:read" : "atlas:readwrite",
    )
  )
    return reply({ error: "Missing DenAtlas permission." }, 403);

  const bookmarksAllowed =
    auth.type !== "apiKey" ||
    apiKeyScopesGrantScope(auth.scopes, "bookmarks:read");

  if (read) {
    if (todoAction)
      return handleTodos(user.id, "GET", url.searchParams, undefined);
    if (itemId !== null) {
      const detail = itemDetail(asker, itemId.slice(0, 128));
      return detail ? reply(detail) : reply({ error: "Not found." }, 404);
    }
    if (organisation) return reply(organisationView(asker));
    if (url.searchParams.has("instances"))
      return reply({
        instances:
          share === "all"
            ? possibleInstances(
                db.$client,
                user.id,
                (url.searchParams.get("instances") ?? "").slice(0, 80),
              )
            : [],
      });
    if (count !== null) {
      if (count) {
        const again = await reopenCount(asker, count.slice(0, 64));
        return again ? reply(again) : reply({ error: "Ask again." }, 404);
      }
      const question = url.searchParams.get("question")?.trim().slice(0, 512);
      if (question) {
        const answer = await askCount(
          asker,
          question,
          url.searchParams.get("prior")?.slice(0, 64),
        );
        return answer
          ? reply(answer)
          : reply({ error: "That isn’t a question this can count." }, 422);
      }
      const plan = planSchema.safeParse(
        safeJson(url.searchParams.get("plan")?.slice(0, 4000)),
      );
      if (!plan.success) return reply({ error: "Invalid question." }, 400);
      return reply(await answerCount(asker, plan.data));
    }
    if (home) {
      const { targets, prefs } = routing(user.id);
      return reply({
        enabled: prefs.home && !!targets.length,
        ingest: prefs.ingest && !!targets.length,
        hasModels: !!targets.length,
        hosts: [...new Set(targets.map((t) => t.host))],
        scope: prefs.scope,
        expand: prefs.expand,
        schemaPlanning: prefs.schemaPlanning,
        compactContext: prefs.compactContext,
        todos: todoistConnected(user.id),
      });
    }
    if (librarian) {
      const { targets, prefs } = routing(user.id);
      const sync = syncStatus(db.$client, user.id);
      return reply({
        ...librarianStatus(db.$client, user.id),
        hasModels: !!targets.length,
        organizeInstructions: prefs.organizeInstructions,
        sync,
      });
    }
    if (wantCatalog) {
      return reply(databaseCatalog(db.$client, user.id, bookmarksAllowed));
    }
    if (assistant) {
      const targets = user.role === "admin" ? routing(user.id).targets : [];
      const config = targets[0];
      return reply({
        turns: conversation(db.$client, user.id),
        provider: config
          ? {
              host: [...new Set(targets.map((t) => t.host))].join(" → "),
              model: config.model,
            }
          : null,
      });
    }
    const entity = url.searchParams.get("history");
    if (entity) {
      if (!/^[a-f0-9]{64}$/.test(entity))
        return reply({ error: "Invalid record ID." }, 400);
      return reply({ observations: history(db.$client, user.id, entity) });
    }
    const query = url.searchParams.get("q") ?? "";
    if (query.length > 512) return reply({ error: "Query too long." }, 400);
    const kinds = listParam(url.searchParams, "kind");
    const tags = listParam(url.searchParams, "tag");
    const sources = listParam(url.searchParams, "source");
    const factKey = (url.searchParams.get("factKey") ?? "").slice(0, 40);
    const factValue = (url.searchParams.get("factValue") ?? "").slice(0, 80);
    const rawStatus = url.searchParams.get("status") ?? "";
    const status = VALID_STATUSES.has(rawStatus)
      ? (rawStatus as AtlasStatus)
      : "";
    const rawSort = url.searchParams.get("sort") ?? "relevance";
    const sort = VALID_SORTS.has(rawSort)
      ? (rawSort as
          | "relevance"
          | "newest"
          | "oldest"
          | "title"
          | "observations")
      : "relevance";
    const limitParam = Number(url.searchParams.get("limit"));
    const offsetParam = Number(url.searchParams.get("offset"));
    const limit =
      Number.isFinite(limitParam) && limitParam >= 1
        ? Math.min(100, Math.round(limitParam))
        : 30;
    const offset =
      Number.isFinite(offsetParam) && offsetParam >= 0
        ? Math.min(10000, Math.round(offsetParam))
        : 0;
    const opinions = listParam(url.searchParams, "opinion");
    const result = queryDatabase(db.$client, user.id, {
      opinions: OPINION_FILTERS.filter((one) => opinions.includes(one)),
      share,
      q: query,
      kinds,
      tags,
      sources,
      factKey,
      factValue,
      status,
      sort,
      includeBookmarks: bookmarksAllowed,
      limit,
      offset,
    });
    return reply({
      records: dressRecords(db.$client, user.id, result.records, share),
      totalMatched: result.totalMatched,
    });
  }

  if (auth.type !== "apiKey" && !isAllowedOrigin(request))
    return reply({ error: "Invalid origin." }, 403);
  if (getReadOnlyModeError(serverConfig))
    return reply({ error: "Read-only mode." }, 403);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
    return reply({ error: "JSON required." }, 415);
  const reader = request.body?.getReader();
  if (!reader) return reply({ error: "Missing body." }, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > (importAction ? 2_000_000 : 160000)) {
      await reader.cancel();
      return reply({ error: "Payload too large." }, 413);
    }
    chunks.push(value);
  }

  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (todoAction)
      return await handleTodos(user.id, request.method, url.searchParams, body);

    if (marking) {
      const detail = markItem(
        asker,
        markSchema.parse(body),
        auth.type === "apiKey" ? "app" : "web",
      );
      return detail ? reply(detail) : reply({ error: "Not found." }, 404);
    }

    if (organisation) {
      const outcome = organise(asker, organiseSchema.parse(body));
      return reply({ ...organisationView(asker), outcome });
    }

    if (request.method === "PATCH") {
      const parsed = patchSchema.parse(body);
      const current = getEvidenceById(db.$client, user.id, parsed.evidenceId);
      if (!current) return reply({ error: "Record not found." }, 404);
      const updated = saveStructure(db.$client, user.id, parsed.evidenceId, {
        kind: parsed.kind ?? current.kind,
        title: parsed.title ?? current.title,
        summary: parsed.summary ?? current.summary,
        tags: parsed.tags ?? current.tags,
        keywords: parsed.keywords ?? current.keywords,
        facts: parsed.facts ?? current.facts,
        status: "edited",
        aiModel: null,
      });
      if (!updated) return reply({ error: "Record not found." }, 404);
      return reply({ record: updated });
    }

    if (librarian) {
      const parsed = z
        .strictObject({
          action: z.enum([
            "start",
            "stop",
            "tidy",
            "retry",
            "reorganize",
            "sync_bookmarks",
            "sync_all",
          ]),
          instructions: z.string().trim().max(1000).optional(),
          saveInstructions: z.boolean().optional(),
          includeEdited: z.boolean().optional(),
        })
        .parse(body);
      if (parsed.action === "stop") {
        stopLibrarian(user.id);
      } else if (parsed.action === "sync_bookmarks") {
        const res = syncKarakeepBookmarks(db.$client, user.id);
        const { targets, prefs } = routing(user.id);
        if (res.added > 0 && prefs.ingest && targets.length) {
          startLibrarian(db.$client, user.id, targets, prefs, "organize");
        }
        return reply({
          ...librarianStatus(db.$client, user.id),
          hasModels: !!targets.length,
          organizeInstructions: prefs.organizeInstructions,
          sync: ensureAutoSync(db.$client, user.id),
          syncedBookmarks: res,
        });
      } else if (parsed.action === "sync_all") {
        const sync = await syncAllSources(db.$client, user.id, request.signal);
        const { targets, prefs } = routing(user.id);
        return reply({
          ...librarianStatus(db.$client, user.id),
          hasModels: !!targets.length,
          organizeInstructions: prefs.organizeInstructions,
          sync,
        });
      } else {
        const { targets, prefs } = routing(user.id);
        if (!targets.length)
          return reply({ error: "Configure an AI model in Setup first." }, 409);
        if (parsed.saveInstructions && parsed.instructions !== undefined) {
          saveOrganizeInstructions(user.id, parsed.instructions);
        }
        startLibrarian(
          db.$client,
          user.id,
          targets,
          prefs,
          parsed.action === "start" ? "organize" : parsed.action,
          {
            instructions: parsed.instructions,
            includeEdited: parsed.includeEdited,
          },
        );
      }
      const { targets, prefs } = routing(user.id);
      return reply({
        ...librarianStatus(db.$client, user.id),
        hasModels: !!targets.length,
        organizeInstructions: prefs.organizeInstructions,
        sync: ensureAutoSync(db.$client, user.id),
      });
    }

    if (importAction) {
      const parsed = importSchema.parse(body);
      let added = 0;
      let duplicates = 0;
      let skipped = 0;
      for (const item of parsed.items) {
        const title = item.title.replace(/\s+/g, " ").trim().slice(0, 300);
        let url: string | null = null;
        if (item.url) {
          try {
            const candidate = new URL(item.url.trim());
            if (
              candidate.protocol === "http:" ||
              candidate.protocol === "https:"
            )
              url = candidate.href;
          } catch {
            url = null;
          }
        }
        const notes = item.notes?.trim() ?? "";
        if ((item.url && !url) || (!url && !title && !notes)) {
          skipped++;
          continue;
        }
        const text = [url ? `${title} ${url}`.trim() : title, notes]
          .filter(Boolean)
          .join("\n");
        const folders = item.folders.map((f) => f.trim()).filter(Boolean);
        const why = folders.length
          ? `${parsed.source} › ${folders.join(" › ")}`.slice(0, 2000)
          : undefined;
        const stamp = item.addedAt ?? 0;
        const ms =
          stamp > 1e14 ? stamp / 1000 : stamp > 1e11 ? stamp : stamp * 1000;
        const addedAt =
          ms > Date.UTC(1990, 0, 1) && ms < Date.now() + 86400000
            ? new Date(ms)
            : null;
        const requestId = importRequestId([
          parsed.source,
          url ?? "",
          title,
          notes,
        ]);
        if (
          db.$client
            .prepare(
              "SELECT 1 FROM atlasReceipts WHERE owner=? AND requestId=?",
            )
            .get(user.id, requestId)
        ) {
          duplicates++;
          continue;
        }
        try {
          const result = capture(
            db.$client,
            user.id,
            {
              requestId,
              text,
              why,
              source: parsed.source,
              externalId: url ?? undefined,
            },
            addedAt?.toISOString(),
          );
          added++;
          const tags = [...item.tags, ...folders]
            .map(normalizeTag)
            .filter((tag) => tag && !GENERIC_FOLDERS.has(tag))
            .slice(0, 8);
          const entries = receiptEntries(db.$client, user.id, result.receiptId);
          for (const entry of entries?.entries ?? [])
            saveStructure(db.$client, user.id, entry.evidenceId, {
              title: entry.title,
              kind: entry.url ? "link" : "note",
              tags,
              status: "raw",
              aiModel: null,
            });
        } catch {
          skipped++;
        }
      }
      const { targets, prefs } = routing(user.id);
      const organizing =
        added > 0 && user.role === "admin" && prefs.ingest && targets.length > 0
          ? startLibrarian(db.$client, user.id, targets, prefs) ||
            librarianStatus(db.$client, user.id).running
          : false;
      return reply({ added, duplicates, skipped, organizing });
    }

    if (organizeAction) {
      const parsed = z
        .union([
          z.strictObject({ evidenceId: z.number().int().positive() }),
          z.strictObject({
            batch: z.literal(true),
            limit: z.number().int().min(1).max(10).default(5),
          }),
        ])
        .parse(body);
      const { targets, prefs } = routing(user.id);
      if (!targets.length)
        return reply({ error: "Configure an AI model in Setup first." }, 409);
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(90000),
      ]);
      if ("evidenceId" in parsed) {
        const result = await structureSingleEvidence(
          db.$client,
          user.id,
          parsed.evidenceId,
          targets,
          prefs,
          signal,
        );
        if (!result.record) return reply({ error: "Record not found." }, 404);
        return reply(result);
      }
      const pending = unindexedEvidence(db.$client, user.id, parsed.limit);
      let indexed = 0;
      let local = 0;
      let failed = 0;
      let lastModel: string | undefined;
      let lastHost: string | undefined;
      for (const item of pending) {
        if (signal.aborted) break;
        const outcome = await structureSingleEvidence(
          db.$client,
          user.id,
          item.evidenceId,
          targets,
          prefs,
          signal,
        );
        if (outcome.status === "indexed") {
          indexed++;
          lastModel = outcome.model ?? lastModel;
          lastHost = outcome.host ?? lastHost;
        } else if (outcome.status === "local") {
          local++;
        } else {
          failed++;
        }
      }
      const catalog = databaseCatalog(db.$client, user.id, true);
      return reply({
        processed: indexed + local + failed,
        indexed,
        local,
        failed,
        remaining: catalog.rawCount,
        model: lastModel,
        host: lastHost,
      });
    }

    if (home) {
      const {
        question,
        source,
        kind,
        tag,
        factKey,
        expand,
        local,
        ...context
      } = z
        .strictObject({
          question: z.string().trim().min(1).max(512),
          source: z.string().max(128).default(""),
          kind: z.string().max(32).default(""),
          tag: z.string().max(40).default(""),
          factKey: z.string().max(40).default(""),
          expand: z.boolean().default(true),
          /** Nothing may leave this server. */
          local: z.boolean().default(false),
          ...contextSchema.shape,
        })
        .parse(body);
      if (sensitive(question)) return reply({ blocked: true });
      // Exact counts and opinions don't need an AI, so they work without one.
      const direct = await converse(
        asker,
        question,
        context,
        !!(source || kind || tag || factKey),
      );
      if (direct) return reply(direct);
      if (user.role !== "admin" || local) return reply({}, 409);
      const { targets, prefs } = routing(user.id);
      if (!prefs.home || !targets.length) return reply({}, 409);
      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(85000),
      ]);
      const catalog = databaseCatalog(db.$client, user.id, true);

      let plan: QueryPlan | null = null;
      let planMeta: {
        model?: string;
        host?: string;
        fallback?: boolean;
      } | null = null;
      let expandedTerms: string | undefined;

      const todos = todoistConnected(user.id);
      if (todos || (prefs.expand && expand)) {
        // Only the planner can tell a to-do request from a search.
        if (todos || prefs.schemaPlanning) {
          const planned = await route(targets, prefs, signal, (config, s) =>
            planQuery(question, catalog, s, config, todos),
          );
          if (planned) {
            plan = planned.value;
            planMeta = planned;
            if (plan.terms.length) expandedTerms = plan.terms.join(" ");
          }
        } else {
          const extra = await route(targets, prefs, signal, (config, s) =>
            expandQuery(question, s, config),
          );
          if (extra) {
            expandedTerms = extra.value;
            planMeta = extra;
          }
        }
      }

      const planner = {
        model: planMeta?.model,
        host: planMeta?.host,
        fallback: planMeta?.fallback,
      };
      if (plan?.todo && plan.todo.action !== "find")
        return reply({
          ...planner,
          ...(await changeTodos(user.id, plan.todo, question)),
        });
      if (plan?.opinion) {
        const suggested = suggestOpinion(
          asker,
          question,
          plan.opinion,
          context,
        );
        if (suggested) return reply({ ...planner, ...suggested });
      }
      if (plan?.inventory)
        return reply({
          ...planner,
          ...(await answerCount(asker, plan.inventory)),
        });
      if (plan?.todo) {
        const found = await planTodos(user.id, plan.todo);
        const records = found.todos
          .map(todoRecord)
          .filter((item) => !sensitive(JSON.stringify(item)));
        if (!records.length)
          return reply({ ...planner, records, todo: "not_found" });
        const citations = records.map((item) => toRichCitation(item));
        const answer = await route(targets, prefs, signal, (config, s) =>
          summarize(question, citations, s, config, prefs, {
            totalInDb: found.more ? undefined : records.length,
            intent: "list",
          }),
        );
        return reply({
          records,
          answer: answer?.value,
          model: answer?.model ?? planner.model,
          host: answer?.host ?? planner.host,
          fallback: answer?.fallback || planner.fallback,
        });
      }

      const baseFilters = {
        // Left out before anything is grouped, so nothing shows through.
        share: prefs.scope,
        kinds: kind ? [kind] : [],
        tags: tag ? [tag] : [],
        sources: source ? [source] : [],
        factKey: factKey || "",
        limit: 30,
      };

      const plannedResult = plan
        ? queryDatabase(db.$client, user.id, {
            q: plan.terms.join(" "),
            kinds: baseFilters.kinds.length ? baseFilters.kinds : plan.kinds,
            tags: baseFilters.tags.length ? baseFilters.tags : plan.tags,
            sources: baseFilters.sources.length
              ? baseFilters.sources
              : plan.sources,
            factKey: baseFilters.factKey || plan.factKey,
            factValue: baseFilters.factKey ? "" : plan.factValue,
            share: prefs.scope,
            limit: 30,
          })
        : { records: [], totalMatched: 0 };

      const directResult = queryDatabase(db.$client, user.id, {
        ...baseFilters,
        q: question,
      });

      const broadPlanned =
        expandedTerms && plannedResult.records.length < prefs.citations
          ? queryDatabase(db.$client, user.id, {
              ...baseFilters,
              q: expandedTerms,
            })
          : { records: [], totalMatched: 0 };

      // "What's on Proxmox?" needs everything there, not the best few matches.
      const wantsAll = plan?.intent === "list" || plan?.intent === "count";
      const group =
        plan &&
        wantsAll &&
        plan.kinds.length + plan.tags.length + plan.sources.length > 0
          ? queryDatabase(db.$client, user.id, {
              ...baseFilters,
              kinds: baseFilters.kinds.length ? baseFilters.kinds : plan.kinds,
              tags: baseFilters.tags.length ? baseFilters.tags : plan.tags,
              sources: baseFilters.sources.length
                ? baseFilters.sources
                : plan.sources,
              limit: LIST_SIZE,
            })
          : null;
      const everything =
        group && group.totalMatched <= LIST_SIZE ? group.records : [];
      const shown = everything.length
        ? everything.length + prefs.citations
        : prefs.citations * (wantsAll ? 4 : 1);

      const lists = [
        plannedResult.records,
        directResult.records,
        broadPlanned.records,
      ];
      const maxLen = Math.max(...lists.map((l) => l.length), 0);
      const pool = new Map<string, AtlasRecord>();
      for (const item of everything)
        if (visibleToAi(item, prefs.scope)) pool.set(item.id, item);
      for (let i = 0; i < maxLen; i++) {
        for (const list of lists) {
          const item = list[i];
          if (!item || pool.has(item.id)) continue;
          if (!visibleToAi(item, prefs.scope)) continue;
          pool.set(item.id, item);
        }
      }

      const matchedInDb = pool.size;
      const related =
        plan?.terms.length && !source && !kind && !tag && !factKey && todos
          ? await searchTodos(user.id, plan.terms.join(" "), 3).catch(() => [])
          : [];
      const relatedTodos = related
        .map(({ todo }) => todoRecord(todo))
        .filter((item) => visibleToAi(item, prefs.scope));
      const records: ItemRecord[] = [
        ...byLiking(
          dressRecords(
            db.$client,
            user.id,
            [...pool.values()],
            prefs.scope,
          ).filter((item) => visibleToAi(item, prefs.scope)),
          question,
        ).slice(0, shown),
        ...relatedTodos,
      ];
      const citations = records.map((item) => toRichCitation(item, false));
      const dbMeta = {
        totalInDb: catalog.totalRecords,
        matchedInDb,
        intent: plan?.intent ?? "lookup",
      };
      const { sentBytes } = buildEvidencePayload(
        question,
        citations,
        prefs.compactContext,
        dbMeta,
      );
      const answerPrefs = wantsAll
        ? {
            ...prefs,
            tokens: Math.max(prefs.tokens, LIST_TOKENS),
            timeout: Math.max(prefs.timeout, LIST_TIMEOUT),
          }
        : prefs;
      const answer = citations.length
        ? await route(targets, answerPrefs, signal, (config, s) =>
            summarize(question, citations, s, config, answerPrefs, dbMeta),
          )
        : null;
      return reply({
        records,
        answer: answer?.value,
        model: answer?.model ?? planMeta?.model,
        host: answer?.host ?? planMeta?.host,
        fallback: answer?.fallback || planMeta?.fallback,
        terms: expandedTerms,
        plan,
        dbStats: {
          totalInDb: catalog.totalRecords,
          matchedInDb,
          sentToAi: citations.length,
          sentBytes: citations.length ? sentBytes : 0,
          compact: prefs.compactContext,
        },
      });
    }

    if (assistant) {
      if (request.method === "DELETE") {
        z.strictObject({ confirm: z.literal(true) }).parse(body);
        clearConversation(db.$client, user.id);
        return reply({ ok: true });
      }
      const { question, selected } = z
        .strictObject({
          question: z.string().trim().min(1).max(512),
          selected: z.array(z.string().max(128)).max(5).default([]),
        })
        .parse(body);
      const matches = recall(db.$client, user.id, question).slice(0, 5);
      const ai = user.role === "admin" ? routing(user.id) : null;
      const config = ai?.targets[0];
      const chosen = selected.length
        ? matches.filter(
            (item) =>
              selected.includes(item.receiptId + ":" + item.id) &&
              item.receiptId &&
              item.source === "Manual",
          )
        : matches;
      if (selected.length && (!config || chosen.length !== selected.length))
        return reply(
          { error: "Review the current evidence before sharing." },
          409,
        );
      const citations = chosen.map((item) => toRichCitation(item, true));
      const response =
        selected.length && ai
          ? await route(
              ai.targets,
              ai.prefs,
              request.signal,
              (target, signal) =>
                summarize(question, citations, signal, target, ai.prefs),
            )
          : null;
      const answer = response?.value ?? null;
      const turn = {
        question,
        citations,
        answer,
        model: selected.length
          ? (response?.model ?? config?.model ?? null)
          : null,
      };
      if (!request.signal.aborted) rememberTurn(db.$client, user.id, turn);
      return reply(turn);
    }

    if (request.method === "DELETE") {
      const { receiptId } = z.strictObject({ receiptId: z.uuid() }).parse(body);
      undo(db.$client, user.id, receiptId);
      return reply({ ok: true });
    }

    const parsed = input.parse(body);
    const { organize, ...captureInput } = parsed;
    const saved = capture(db.$client, user.id, captureInput);

    const shouldOrganize = user.role === "admin" && organize !== false;
    if (shouldOrganize) {
      const { targets, prefs } = routing(user.id);
      if (targets.length && (organize === true || prefs.ingest)) {
        const existing = receiptEntries(db.$client, user.id, saved.receiptId);
        const alreadyIndexed = existing?.entries.some((entry) => {
          const rec = getEvidenceById(db.$client, user.id, entry.evidenceId);
          return rec && (rec.status === "indexed" || rec.status === "edited");
        });
        if (!alreadyIndexed) {
          const signal = AbortSignal.any([
            request.signal,
            AbortSignal.timeout(45000),
          ]);
          const outcome = await structureCapture(
            db.$client,
            user.id,
            saved.receiptId,
            targets,
            prefs,
            signal,
          );
          return reply({
            receiptId: saved.receiptId,
            count: outcome.records.length || saved.count,
            tasks: outcome.tasks,
            aiStatus: outcome.status,
            aiModel: outcome.model ?? null,
            aiHost: outcome.host ?? null,
            aiFallback: outcome.fallback ?? false,
            records: outcome.records,
          });
        }
      }
    }

    return reply({
      ...saved,
      aiStatus: organize === false ? "local" : "raw",
    });
  } catch (error) {
    // Only the Ask box gets here, and it shows the answer as it is.
    if (error instanceof TodoistError) return reply({ answer: error.message });
    if (error instanceof ConflictError)
      return reply({ error: error.message, revision: error.revision }, 409);
    if (error instanceof NoSuchItemError)
      return reply({ error: error.message }, 404);
    if (error instanceof CaptureError)
      return reply({ error: error.message }, 400);
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      return reply({ error: "Invalid capture request." }, 400);
    return reply(
      { error: "Capture unavailable. Retry with the same request ID." },
      503,
    );
  }
}
