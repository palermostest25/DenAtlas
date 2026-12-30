import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

import type { AtlasRecord } from "@karakeep/db/atlas";
import serverConfig from "@karakeep/shared/config";

import { sensitive } from "./atlasModels";
import { save, settings } from "./atlasSetup";

const API = "https://api.todoist.com";
const AUTHORIZE = "https://app.todoist.com/oauth/authorize";
const SCOPE = "data:read_write";

/** Starts the connection, and is where Todoist sends the owner back to. */
export const TODOIST_URL = `${serverConfig.publicUrl}/api/atlas/todoist`;

type TodoistProblem =
  | "sign_in"
  | "access"
  | "gone"
  | "invalid"
  | "busy"
  | "down";

/** A problem worth telling the user about, in words they can act on. */
export class TodoistError extends Error {
  code: TodoistProblem;
  /** Seconds Todoist asked to wait, if it did. */
  retryAfter: number;
  constructor(message: string, code: TodoistProblem = "down", retryAfter = 0) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const RECONNECT = `Todoist needs connecting again: ${TODOIST_URL}`;

// Kept in the encrypted key, which can also hold a pasted API token.
const loginSchema = z.strictObject({
  clientId: z.string().min(1),
  access: z.string().min(1),
  refresh: z.string().min(1),
  expires: z.number(),
});
type Login = z.infer<typeof loginSchema>;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});

const taskSchema = z.object({
  id: z.string(),
  content: z.string(),
  description: z.string().nullish(),
  project_id: z.string().nullish(),
  labels: z.array(z.string()).nullish(),
  priority: z.number().nullish(),
  due: z
    .object({ date: z.string(), string: z.string().nullish() })
    .nullish()
    .catch(null),
  deadline: z.object({ date: z.string() }).nullish().catch(null),
  added_at: z.string().nullish(),
});
export type Todo = z.infer<typeof taskSchema>;

const pageSchema = z.object({
  results: z.array(z.unknown()),
  next_cursor: z.string().nullish(),
});
const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  is_shared: z.boolean().nullish(),
  /** Set for a team's projects. */
  workspace_id: z.unknown().optional(),
  is_archived: z.boolean().nullish(),
  inbox_project: z.boolean().nullish(),
});
export type TodoProject = z.infer<typeof projectSchema>;
const sectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  project_id: z.string(),
  is_archived: z.boolean().nullish(),
});
export type TodoSection = z.infer<typeof sectionSchema>;
const labelSchema = z.object({ id: z.string(), name: z.string() });
export type TodoLabel = z.infer<typeof labelSchema>;

/** A task with everything an import rule can look at. */
const fullTaskSchema = taskSchema.extend({
  section_id: z.string().nullish(),
  parent_id: z.string().nullish(),
  checked: z.boolean().nullish(),
  is_deleted: z.boolean().nullish(),
  updated_at: z.string().nullish(),
  due: z
    .object({
      date: z.string(),
      string: z.string().nullish(),
      is_recurring: z.boolean().nullish(),
    })
    .nullish(),
});
export type FullTodo = z.infer<typeof fullTaskSchema>;
const commentSchema = z.object({
  id: z.string(),
  content: z.string().nullish(),
  posted_at: z.string().nullish(),
  is_deleted: z.boolean().nullish(),
  file_attachment: z
    .object({
      resource_type: z.string().nullish(),
      url: z.string().nullish(),
      file_url: z.string().nullish(),
      title: z.string().nullish(),
      file_name: z.string().nullish(),
    })
    .nullish()
    .catch(null),
});
export type TodoComment = z.infer<typeof commentSchema>;

/** Where to-dos that have been ticked off are saved in the atlas. */
export const DONE_TODOS = "todoist:primary";

const doneSchema = taskSchema.extend({
  completed_at: z.iso.datetime({ offset: true }),
  completed_by_uid: z.string().nullish(),
});
type DoneTodo = z.infer<typeof doneSchema>;
const donePageSchema = z.object({
  items: z.array(z.unknown()),
  next_cursor: z.string().nullish(),
});
const userSchema = z.object({ id: z.string(), joined_at: z.string() });

// Todoist gives up to three months of finished to-dos at a time.
const DONE_WINDOW = 89 * 24 * 3600_000;

function savedKey(owner: string) {
  const key = settings(owner).todoist?.key;
  if (!key) return null;
  if (!key.startsWith("{")) return { token: key, login: null };
  const login = loginSchema.parse(JSON.parse(key));
  return { token: login.access, login };
}

export function todoistConnected(owner: string) {
  return !!settings(owner).todoist?.key;
}

function saveLogin(owner: string, clientId: string, body: unknown) {
  const token = tokenSchema.parse(body);
  const login: Login = {
    clientId,
    access: token.access_token,
    refresh: token.refresh_token,
    expires: Date.now() + token.expires_in * 1000,
  };
  save(owner, "todoist", {
    origin: "",
    detail: "",
    key: JSON.stringify(login),
  });
  return login.access;
}

function requestToken(fields: Record<string, string>) {
  return fetch(`${API}/oauth/access_token`, {
    method: "POST",
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw new TodoistError("Todoist isn't responding.");
  });
}

// A refresh token works once, and using an old one signs DenAtlas out, so
// requests that need a new token at the same time share one refresh.
const refreshing: Map<string, Promise<string>> = ((
  globalThis as { __atlasTodoist?: Map<string, Promise<string>> }
).__atlasTodoist ??= new Map());

function refresh(owner: string, login: Login) {
  let pending = refreshing.get(owner);
  if (!pending) {
    pending = (async () => {
      const response = await requestToken({
        client_id: login.clientId,
        grant_type: "refresh_token",
        refresh_token: login.refresh,
      });
      if (response.status === 400 || response.status === 401)
        throw new TodoistError(RECONNECT, "sign_in");
      if (!response.ok) throw new TodoistError("Todoist isn't responding.");
      return saveLogin(owner, login.clientId, await response.json());
    })().finally(() => refreshing.delete(owner));
    refreshing.set(owner, pending);
  }
  return pending;
}

async function call(
  owner: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
) {
  const saved = savedKey(owner);
  if (!saved)
    throw new TodoistError(
      `Todoist isn't connected. Connect: ${TODOIST_URL}`,
      "sign_in",
    );
  const { login } = saved;
  let token = saved.token;
  if (login && login.expires < Date.now() + 60_000)
    token = await refresh(owner, login);

  const send = () =>
    fetch(`${API}/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    }).catch(() => {
      throw new TodoistError("Todoist isn't responding.");
    });

  let response = await send();
  if (response.status === 401) {
    // Another request may have replaced the token in the meantime.
    const latest = savedKey(owner);
    if (!latest?.login) throw new TodoistError(RECONNECT, "sign_in");
    token =
      latest.token === token
        ? await refresh(owner, latest.login)
        : latest.token;
    response = await send();
  }
  if (response.status === 401) throw new TodoistError(RECONNECT, "sign_in");
  if (response.status === 403)
    throw new TodoistError(
      `Todoist didn't allow that. Connect again and choose Full access: ${TODOIST_URL}`,
      "access",
    );
  if (response.status === 404)
    throw new TodoistError("That to-do no longer exists.", "gone");
  if (response.status === 400)
    throw new TodoistError(
      "Todoist didn't understand that. Check the date or filter.",
      "invalid",
    );
  if (response.status === 429)
    throw new TodoistError(
      "Todoist asked DenAtlas to slow down.",
      "busy",
      Number(response.headers.get("retry-after")) || 60,
    );
  if (!response.ok) throw new TodoistError("Todoist isn't responding.");
  return response.status === 204 ? null : response.json();
}

/** Every page of a list, so nothing after the first is missed. */
async function listAll<T>(
  owner: string,
  path: string,
  item: z.ZodType<T>,
  signal?: AbortSignal,
) {
  const all: T[] = [];
  let cursor: string | null | undefined;
  do {
    signal?.throwIfAborted();
    const query = new URLSearchParams({
      limit: "200",
      ...(cursor && { cursor }),
    });
    const page = pageSchema.parse(
      await call(
        owner,
        "GET",
        `${path}${path.includes("?") ? "&" : "?"}${query}`,
      ),
    );
    all.push(...page.results.map((result) => item.parse(result)));
    cursor = page.next_cursor;
  } while (cursor);
  return all;
}

export async function todoAccount(owner: string) {
  return userSchema.parse(await call(owner, "GET", "/user"));
}

export function openTodos(owner: string, signal?: AbortSignal) {
  return listAll(owner, "/tasks", fullTaskSchema, signal);
}

/** Subtasks that are still open. */
export function openChildren(owner: string, id: string) {
  return listAll(owner, `/tasks?parent_id=${id}`, fullTaskSchema);
}

/** The task as it is now, or null once it's gone. */
export async function readTodo(owner: string, id: string) {
  try {
    const todo = fullTaskSchema.parse(await call(owner, "GET", `/tasks/${id}`));
    return todo.is_deleted ? null : todo;
  } catch (error) {
    if (error instanceof TodoistError && error.code === "gone") return null;
    throw error;
  }
}

/** All comments on a task, in the order they were posted. */
export async function todoComments(owner: string, id: string) {
  const comments = await listAll(
    owner,
    `/comments?task_id=${id}`,
    commentSchema,
  );
  return comments
    .filter((comment) => !comment.is_deleted)
    .sort((a, b) => (a.posted_at ?? "").localeCompare(b.posted_at ?? ""));
}

export function todoSections(owner: string) {
  return listAll(owner, "/sections", sectionSchema);
}

export function todoLabels(owner: string) {
  return listAll(owner, "/labels", labelSchema);
}

/**
 * Asks Todoist what changed since the last time, which is one small request
 * when nothing did. `changed` is null when everything should be looked at.
 */
export async function todoChanges(owner: string, token: string | null) {
  const answer = z
    .object({
      sync_token: z.string(),
      full_sync: z.boolean().nullish(),
      items: z.array(z.object({ id: z.string() })).default([]),
      notes: z.array(z.object({ item_id: z.string() })).default([]),
      projects: z.array(z.unknown()).default([]),
      sections: z.array(z.unknown()).default([]),
      labels: z.array(z.unknown()).default([]),
    })
    .parse(
      await call(owner, "POST", "/sync", {
        sync_token: token ?? "*",
        resource_types: ["items", "notes", "projects", "sections", "labels"],
      }),
    );
  const everything =
    answer.full_sync ||
    answer.projects.length + answer.sections.length + answer.labels.length > 0;
  return {
    token: answer.sync_token,
    changed: everything
      ? null
      : new Set([
          ...answer.items.map((item) => item.id),
          ...answer.notes.map((note) => note.item_id),
        ]),
  };
}

/** To-dos matching a Todoist filter such as "today | overdue". */
export async function findTodos(owner: string, filter = "", limit = 50) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (filter) params.set("query", filter);
  const page = pageSchema.parse(
    await call(owner, "GET", `/tasks${filter ? "/filter" : ""}?${params}`),
  );
  return {
    todos: page.results.map((task) => taskSchema.parse(task)),
    more: !!page.next_cursor,
  };
}

function words(text: string) {
  return [
    ...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,40}/gu) ?? []),
  ].slice(0, 8);
}

/** To-dos mentioning any of these words, the best matches first. */
export async function searchTodos(owner: string, text: string, limit = 20) {
  const wanted = words(text);
  if (!wanted.length) return [];
  const { todos } = await findTodos(
    owner,
    wanted.map((word) => `search: ${word}`).join(" | "),
    100,
  );
  const hits = (todo: Todo) => {
    const text = `${todo.content} ${todo.description ?? ""}`.toLowerCase();
    return wanted.filter((word) => text.includes(word)).length;
  };
  return todos
    .map((todo) => ({ todo, hits: hits(todo) }))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map(({ todo, hits }) => ({ todo, exact: hits === wanted.length }));
}

export function todoProjects(owner: string) {
  return listAll(owner, "/projects", projectSchema);
}

async function projectId(owner: string, name: string) {
  const projects = await todoProjects(owner);
  const found = projects.find(
    (project) => project.name.toLowerCase() === name.toLowerCase(),
  );
  if (!found)
    throw new TodoistError(
      `There's no Todoist project called "${name}". Projects: ${projects.map((project) => project.name).join(", ")}.`,
    );
  return found.id;
}

export const todoFields = z.strictObject({
  title: z.string().trim().min(1).max(500),
  notes: z.string().trim().max(4000).optional(),
  due: z.string().trim().max(100).optional(),
  priority: z.number().int().min(1).max(4).optional(),
  labels: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  project: z.string().trim().max(120).optional(),
});
type TodoFields = z.infer<typeof todoFields>;

function toTask({ title, notes, due, priority, labels }: Partial<TodoFields>) {
  return {
    content: title,
    description: notes,
    due_string: due || undefined,
    // Todoist's apps call the most urgent priority 1, its API calls it 4.
    priority: priority && 5 - priority,
    labels,
  };
}

export async function addTodo(owner: string, fields: TodoFields) {
  const project = fields.project
    ? await projectId(owner, fields.project)
    : undefined;
  return taskSchema.parse(
    await call(owner, "POST", "/tasks", {
      ...toTask(fields),
      project_id: project,
    }),
  );
}

export async function editTodo(
  owner: string,
  id: string,
  fields: Partial<Omit<TodoFields, "project">>,
) {
  return taskSchema.parse(
    await call(owner, "POST", `/tasks/${id}`, toTask(fields)),
  );
}

export async function completeTodo(owner: string, id: string, done = true) {
  await call(owner, "POST", `/tasks/${id}/${done ? "close" : "reopen"}`);
}

export function todoUrl(id: string) {
  return `https://app.todoist.com/app/task/${encodeURIComponent(id)}`;
}

/** Shows a to-do the way saved items are shown, without saving it. */
export function todoRecord(todo: Todo): AtlasRecord {
  const facts: Record<string, string> = {};
  if (todo.due) facts.due = todo.due.string || todo.due.date;
  if (todo.due?.string && todo.due.string !== todo.due.date)
    facts.date = todo.due.date;
  if (todo.deadline) facts.deadline = todo.deadline.date;
  if (todo.priority && todo.priority > 1)
    facts.priority = String(5 - todo.priority);
  return {
    id: `todoist:${todo.id}`,
    evidenceId: null,
    title: todo.content.replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1"),
    url: todoUrl(todo.id),
    text: [todo.content, todo.description].filter(Boolean).join("\n"),
    source: "Todoist",
    createdAt: todo.added_at ?? new Date().toISOString(),
    why: null,
    receiptId: null,
    observations: 1,
    kind: "task",
    summary: (todo.description ?? "").slice(0, 400),
    tags: todo.labels ?? [],
    facts,
    keywords: "",
    status: "raw",
    aiModel: null,
  };
}

function withoutScheme(link: string) {
  const plain = link.replace(/^https?:\/\//i, "");
  // Longer links are mostly tracking codes.
  return plain.length > 120 ? plain.split(/[/?#]/)[0] : plain;
}

/**
 * A finished to-do as text to save, or null if it may hold a password. Its own
 * link comes first and any others lose their https://, since every full link in
 * a capture becomes an item of its own.
 */
function doneItem(todo: DoneTodo, project?: string) {
  const { content, description, labels } = todo;
  const written = `${content}\n${description ?? ""}`;
  if (sensitive(written) || /\bpass(?:word|code|phrase)s?\b/i.test(written))
    return null;
  const plain = (text: string) =>
    text
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi, "$1 $2")
      .replace(/https?:\/\/\S+/gi, withoutScheme);
  const title = plain(
    content.replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/gi, "$1"),
  );
  return {
    source: DONE_TODOS,
    externalId: todo.id,
    savedAt: new Date(todo.completed_at).toISOString(),
    text: [
      `${todoUrl(todo.id)} ${title}`,
      `To-do ticked off in Todoist on ${todo.completed_at.slice(0, 10)}`,
      plain(content) !== title && plain(content),
      description && plain(description),
      project && `Project: ${project}`,
      labels?.length && `Labels: ${labels.join(", ")}`,
    ]
      .filter(Boolean)
      .join("\n")
      // Captures set lines that start like this aside.
      .replace(/^\s*(?=todo:|remind me\b|\[ \])/gim, "- "),
  };
}

/**
 * What the owner has ticked off since a date, or ever, and the ids of the
 * to-dos that are still open.
 */
export async function doneTodos(
  owner: string,
  since: number | null,
  signal: AbortSignal,
) {
  const me = await todoAccount(owner);
  const projects = new Map(
    (await todoProjects(owner)).map(({ id, name }) => [id, name]),
  );
  const now = Date.now();
  const done = new Map<string, DoneTodo>();
  for (
    let from = since ?? Date.parse(me.joined_at);
    from < now;
    from += DONE_WINDOW
  ) {
    const params = new URLSearchParams({
      since: new Date(from).toISOString(),
      until: new Date(Math.min(from + DONE_WINDOW, now)).toISOString(),
      limit: "200",
    });
    let cursor: string | null | undefined;
    do {
      signal.throwIfAborted();
      const page = donePageSchema.parse(
        await call(
          owner,
          "GET",
          `/tasks/completed/by_completion_date?${params}`,
        ),
      );
      for (const item of page.items) {
        const todo = doneSchema.parse(item);
        // Shared projects also hold what other people finished.
        if ((todo.completed_by_uid ?? me.id) === me.id) done.set(todo.id, todo);
      }
      cursor = page.next_cursor;
      if (cursor) params.set("cursor", cursor);
    } while (cursor);
  }

  const open = new Set((await openTodos(owner, signal)).map(({ id }) => id));

  return {
    items: [...done.values()].flatMap(
      (todo) => doneItem(todo, projects.get(todo.project_id ?? "")) ?? [],
    ),
    open,
  };
}

/** Registers DenAtlas with Todoist and builds the page where the owner allows it. */
export async function startTodoistLogin() {
  const response = await fetch(`${API}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "DenAtlas",
      redirect_uris: [TODOIST_URL],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: SCOPE,
      token_endpoint_auth_method: "none",
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new TodoistError("Todoist isn't responding.");
  const { client_id: clientId } = z
    .object({ client_id: z.string().regex(/^[\w-]{1,200}$/) })
    .parse(await response.json());
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: TODOIST_URL,
    response_type: "code",
    scope: SCOPE,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return {
    url: `${AUTHORIZE}?${query}`,
    // Todoist's ids and ours never contain a dot.
    pending: [clientId, state, verifier].join("."),
  };
}

/** Swaps the code Todoist sent back for a login, if this browser asked for it. */
export async function finishTodoistLogin(
  owner: string,
  pending: string,
  code: string,
  state: string,
) {
  const [clientId, expected, verifier] = pending.split(".");
  if (!verifier || state !== expected) return false;
  const response = await requestToken({
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: TODOIST_URL,
    code_verifier: verifier,
  });
  if (!response.ok) return false;
  saveLogin(owner, clientId, await response.json());
  return true;
}

/** Tells Todoist to forget a login the owner is removing here. */
export async function revokeTodoist(owner: string) {
  const login = savedKey(owner)?.login;
  if (!login) return;
  await fetch(`${API}/api/v1/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: login.refresh,
      token_type_hint: "refresh_token",
      client_id: login.clientId,
    }),
    signal: AbortSignal.timeout(10000),
  });
}
