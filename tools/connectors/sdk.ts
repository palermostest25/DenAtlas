import { once } from "node:events";
import { isIPv4 } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export type Row = Record<string, unknown>;
/** `was` is an ID this item had before, when the service or connector changed it. */
/** What GitHub says about a repository, apart from the text that is saved. */
export type RepoInfo = { name: string; description?: string; homepage?: string; topics?: string[]; license?: string;
  language?: string; archived?: boolean; fork?: boolean };
export type Item = { text: string; externalId: string; was?: string; repo?: RepoInfo };
export type Host = { get(path: string, query?: Record<string, string>): Promise<unknown> };
export type Connector = {
  id: string; name: string; version: `${number}.${number}.${number}`; sdk: 1;
  resources: string[]; auth: "bearer" | "token" | "Token" | "api-key" | "none";
  origin: string | null; routes: RegExp[];
  sync(host: Host): AsyncIterable<Item>;
};
export type Connection = { account: string; workspace?: string; origin?: string; username?: string; token?: string; signal?: AbortSignal };

export function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Expected object");
  return value as Row;
}

export function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw Error("Expected list");
  return value.map(row);
}

export function id(value: unknown): string {
  if (typeof value !== "string" && !Number.isSafeInteger(value)) throw Error("Invalid ID");
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(String(value))) throw Error("Invalid ID");
  return String(value);
}

export function text(...parts: unknown[]): string {
  return parts.filter((part) => typeof part === "string" && part.trim()).join("\n");
}

export function validateConfig(module: Connector, config: Connection) {
  id(module.id);
  id(config.account);
  if (module.sdk !== 1 || !module.routes.length) throw Error("Incompatible module");
  const origin = module.origin ?? config.origin;
  const url = origin ? new URL(origin) : undefined;
  if (!origin || !url || url.origin !== origin) throw Error("Expected canonical origin");
  // URL canonicalization above excludes alternate IP encodings, paths and credentials.
  const privateHttp = (module.id === "arcane" || module.id === "homeassistant") && url.protocol === "http:" && isIPv4(url.hostname) &&
    /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(url.hostname);
  if (!origin.startsWith("https://") && !privateHttp) throw Error("Expected HTTPS origin");
  if (config.username && (module.id !== "arcane" || !config.username.trim())) throw Error("Invalid username");
  if (config.origin && origin !== config.origin) throw Error("Wrong origin");
  if (module.auth !== "none" && !config.token?.trim()) throw Error("Missing credential");
  return origin;
}

async function readBody(response: Response) {
  if (!response.body) throw Error("Empty response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > 8388608) {
      await reader.cancel();
      throw Error("Page too large");
    }
    chunks.push(chunk.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export async function* sync(module: Connector, config: Connection, request = fetch) {
  const origin = validateConfig(module, config);
  const source = `${module.id}:${config.account}`;
  const workspace = id(config.workspace ?? "default");
  const headers = new Headers({ Accept: "application/json" });
  const secrets = config.token ? [config.token] : [];
  if (config.username) {
    const timeout = AbortSignal.timeout(15000);
    const response = await request(new URL("/api/auth/login", origin), {
      method: "POST", redirect: "error", credentials: "omit",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ username: config.username, password: config.token }),
      signal: config.signal ? AbortSignal.any([timeout, config.signal]) : timeout,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("Authentication failed");
    }
    const reply = row(await readBody(response));
    const data = row(reply.data);
    if (reply.success === false || data.success === false || data.mfa ||
        (data.status !== undefined && data.status !== "authenticated") ||
        typeof data.token !== "string" || !/^[A-Za-z0-9_.-]+$/.test(data.token)) throw Error("Authentication failed");
    secrets.push(data.token);
    if (typeof data.refreshToken === "string" && data.refreshToken) secrets.push(data.refreshToken);
    headers.set("Authorization", "Bearer " + data.token);
  } else if (module.auth === "api-key") headers.set("X-Api-Key", config.token!);
  if (module.auth === "bearer") headers.set("Authorization", `Bearer ${config.token}`);
  if (module.auth === "token" || module.auth === "Token") headers.set("Authorization", `${module.auth} ${config.token}`);
  const seen = new Set<string>();
  let requests = 0;
  const host: Host = {
    async get(path, query) {
      const url = new URL(path, origin);
      if (url.origin !== origin || url.pathname !== path || !module.routes.some((route) => route.test(path))) throw Error("Route not allowed");
      url.search = new URLSearchParams(query).toString();
      for (let attempt = 0; ; attempt++) {
        if (++requests > 1000 || url.href.length > 8192) throw Error("Request limit");
        config.signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(15000);
        const response = await request(url, {
          method: "GET", redirect: "error", credentials: "omit", headers,
          signal: config.signal ? AbortSignal.any([timeout, config.signal]) : timeout,
        });
        if (response.ok) return readBody(response);
        await response.body?.cancel();
        const wait = Number(response.headers.get("retry-after") ?? 1);
        if (attempt || ![429, 502, 503, 504].includes(response.status) || !(wait >= 0 && wait <= 10)) throw Error(`Provider HTTP ${response.status}`);
        await delay(wait * 1000, undefined, { signal: config.signal });
      }
    },
  };
  for await (const { text, externalId, was, repo } of module.sync(host)) {
    config.signal?.throwIfAborted();
    if (!text.trim() || text.length > 65536 || ![externalId, was ?? externalId].every((key) => /^[\w:.-]{1,512}$/.test(key))) throw Error("Invalid record");
    if (secrets.some(secret => [text, externalId, was ?? "", JSON.stringify(repo ?? "")].some((value) => value.includes(secret)))) throw Error("Credential reflected");
    if (seen.has(externalId)) continue;
    if (seen.size >= 100000) throw Error("Record limit");
    seen.add(externalId);
    yield { workspace, source, version: module.version, externalId, was, repo, text, operation: "upsert" as const,
      observedAt: new Date().toISOString(), provenance: origin, checkpoint: seen.size };
  }
}

export async function run(module: Connector, config: Connection) {
  for await (const { text, source, externalId, was, repo } of sync(module, config)) {
    if (!process.stdout.write(JSON.stringify({ text, source, externalId, was, repo }) + "\n")) await once(process.stdout, "drain");
  }
}
