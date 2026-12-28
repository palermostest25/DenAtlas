import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

import type { AtlasRecord } from "@karakeep/db/atlas";
import serverConfig from "@karakeep/shared/config";

import { save, settings } from "./atlasSetup";

const API = "https://api.todoist.com";
const AUTHORIZE = "https://app.todoist.com/oauth/authorize";
const SCOPE = "data:read_write";

/** Starts the connection, and is where Todoist sends the owner back to. */
export const TODOIST_URL = `${serverConfig.publicUrl}/api/atlas/todoist`;

/** A problem worth telling the user about, in words they can act on. */
export class TodoistError extends Error {}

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
const projectSchema = z.object({ id: z.string(), name: z.string() });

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
        throw new TodoistError(RECONNECT);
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
    throw new TodoistError(`Todoist isn't connected. Connect: ${TODOIST_URL}`);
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
    if (!latest?.login) throw new TodoistError(RECONNECT);
    token =
      latest.token === token
        ? await refresh(owner, latest.login)
        : latest.token;
    response = await send();
  }
  if (response.status === 401) throw new TodoistError(RECONNECT);
  if (response.status === 403)
    throw new TodoistError(
      `Todoist didn't allow that. Connect again and choose Full access: ${TODOIST_URL}`,
    );
  if (response.status === 404)
    throw new TodoistError("That to-do no longer exists.");
  if (response.status === 400)
    throw new TodoistError(
      "Todoist didn't understand that. Check the date or filter.",
    );
  if (!response.ok) throw new TodoistError("Todoist isn't responding.");
  return response.status === 204 ? null : response.json();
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

export async function todoProjects(owner: string) {
  const page = pageSchema.parse(
    await call(owner, "GET", "/projects?limit=200"),
  );
  return page.results.map((project) => projectSchema.parse(project));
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
    url: `https://app.todoist.com/app/task/${encodeURIComponent(todo.id)}`,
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
