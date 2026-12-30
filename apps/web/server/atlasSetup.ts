import { execFile } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

import serverConfig from "@karakeep/shared/config";

import {
  isSlot,
  modelConfig,
  options,
  privateAddress,
  slots,
} from "./atlasModels";
import type { Target } from "./atlasModels";

export const provider = z.enum([
  ...slots,
  "github",
  "arcane",
  "proxmox",
  "truenas",
  "network",
  "todoist",
  "gitlab",
  "gitea",
  "linkwarden",
  "raindrop",
  "paperless",
  "homeassistant",
  "json",
]);
export type Provider = z.infer<typeof provider>;
export const connection = z.strictObject({
  username: z.string().trim().max(128).optional(),
  options: options.optional(),
  anonymous: z.boolean().optional(),
  /** Whether repositories saved here are starred on GitHub too. */
  star: z.boolean().optional(),
  lan: z.boolean().optional(),
  origin: z.string().trim().max(512).default(""),
  detail: z.string().trim().max(2048).default(""),
  key: z
    .string()
    .max(4096)
    .regex(/^[^\r\n\0]*$/)
    .default(""),
});
type Connection = z.output<typeof connection>;
type Settings = Partial<Record<Provider, Connection>>;

function location(owner: string) {
  const id = createHash("sha256").update(owner).digest("hex");
  return {
    file: join(serverConfig.dataDir, ".atlas-" + id),
    key: createHash("sha256")
      .update("atlas-settings-v1:" + id + ":" + serverConfig.signingSecret())
      .digest(),
  };
}

export function settings(owner: string): Settings {
  const { file, key } = location(owner);
  if (!existsSync(file)) return {};
  const bytes = readFileSync(file);
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return z
    .partialRecord(provider, connection)
    .parse(
      JSON.parse(
        Buffer.concat([
          cipher.update(bytes.subarray(28)),
          cipher.final(),
        ]).toString(),
      ),
    );
}

const USERNAME_PROVIDERS = new Set<Provider>([
  "arcane",
  "truenas",
  "proxmox",
  "github",
]);

export function resolveConnection(
  current: Settings,
  name: Provider,
  value: Connection,
) {
  if (value.username && !USERNAME_PROVIDERS.has(name))
    throw Error("Username unsupported");
  if (!isSlot(name) && value.options) throw Error("Unsupported options");
  if (!isSlot(name) && value.anonymous && name !== "github")
    throw Error("Anonymous unsupported");
  if (name === "github" && value.anonymous && !value.username?.trim())
    throw Error("GitHub username required for public sync");
  if (
    name === "github" &&
    value.username &&
    !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(value.username.trim())
  )
    throw Error("Invalid GitHub username");
  if (!value.username || name === "github") value.key = value.key.trim();
  const previous = current[name];
  if (name !== "github") delete value.star;
  // The username alone is enough to read stars, so saving it keeps the token
  // that is there for giving them.
  else if (
    previous?.star &&
    value.anonymous &&
    value.username?.toLowerCase() === previous.username?.toLowerCase()
  ) {
    delete value.anonymous;
    value.star = true;
    value.key = previous.key;
  }
  if (name === "github" || name === "todoist" || name === "raindrop")
    value.origin = "";
  else if (name === "network") {
    const tokens = value.origin
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (
      !tokens.length ||
      tokens.some(
        (t) =>
          !/^(?:10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2})(?:\/(?:2[2-9]|3[0-2]))?$/.test(
            t,
          ),
      )
    )
      throw Error("Invalid private LAN subnet");
    value.origin = tokens.join(", ");
    if (value.detail) {
      const ports = value.detail
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (
        ports.some((p) => {
          const n = Number(p);
          return !Number.isInteger(n) || n < 1 || n > 65535;
        })
      )
        throw Error("Invalid port list");
      value.detail = ports.join(", ");
    }
    value.key = "";
  } else {
    const url = new URL(value.origin);
    const lanHttpAllowed =
      value.lan &&
      (isSlot(name) ||
        name === "arcane" ||
        name === "truenas" ||
        name === "homeassistant") &&
      privateAddress(url);
    if (
      (url.protocol !== "https:" && !lanHttpAllowed) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (!isSlot(name) && url.pathname !== "/")
    )
      throw Error("Invalid HTTPS address");
    value.origin = url.href.replace(/\/$/, "");
  }
  if (name === "json") {
    if (!/^\/[\w-]+(?:\/[\w-]+)*(?:\.json)?$/.test(value.detail))
      throw Error("Invalid path");
    value.key = "";
  } else if (name === "network") {
    value.key = "";
  } else {
    if (value.anonymous) value.key = "";
    else if (
      !value.key &&
      previous?.origin === value.origin &&
      (previous.username || "") === (value.username || "")
    )
      value.key = previous.key;
    if (!value.key && !value.anonymous) throw Error("Missing credential");
  }
  if (isSlot(name) && !value.detail) throw Error("Missing detail");
  return value;
}

function persistSettings(owner: string, current: Settings) {
  const { file, key } = location(owner);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(current)),
    cipher.final(),
  ]);
  const temp = file + "." + nonce.toString("hex");
  writeFileSync(temp, Buffer.concat([nonce, cipher.getAuthTag(), data]), {
    mode: 0o600,
    flag: "wx",
  });
  renameSync(temp, file);
}

export function save(owner: string, name: Provider, value: Connection | null) {
  const current = settings(owner);
  if (value) current[name] = resolveConnection(current, name, value);
  else delete current[name];
  persistSettings(owner, current);
}

export function saveOrganizeInstructions(owner: string, instructions: string) {
  const current = settings(owner);
  if (!current.assistant) return false;
  const existingOpts = current.assistant.options ?? options.parse({});
  current.assistant = {
    ...current.assistant,
    options: options.parse({
      ...existingOpts,
      organizeInstructions: instructions.trim().slice(0, 1000),
    }),
  };
  persistSettings(owner, current);
  return true;
}

export function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  if (origin === new URL(serverConfig.publicUrl).origin) return true;
  for (const trusted of serverConfig.auth.trustedOrigins) {
    if (trusted === "*") {
      const host =
        request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
        request.headers.get("host") ||
        new URL(request.url).host;
      if (host && (origin === `https://${host}` || origin === `http://${host}`))
        return true;
    } else if (origin === trusted) {
      return true;
    }
  }
  return false;
}

export function publicSettings(owner: string) {
  return Object.fromEntries(
    Object.entries(settings(owner)).map(([name, { key: _key, ...rest }]) => [
      name,
      rest,
    ]),
  );
}

export function routing(owner: string) {
  const saved = settings(owner);
  const primary = modelConfig(saved.assistant);
  const prefs = saved.assistant?.options ?? options.parse({});
  const targets: Target[] = primary ? [primary] : [];
  if (primary && prefs.fallback)
    for (const name of ["backup", "reserve"] as const) {
      const endpoint = saved[name];
      const config = endpoint && modelConfig(endpoint);
      if (config) targets.push(config);
    }
  return { targets, prefs };
}

const repoInfo = z.object({
  name: z.string().regex(/^[\w-]+\/[\w.-]+$/),
  description: z.string().optional(),
  homepage: z.string().optional(),
  topics: z.array(z.string()).optional(),
  license: z.string().optional(),
  language: z.string().optional(),
  archived: z.boolean().optional(),
  fork: z.boolean().optional(),
});
export type RepoInfo = z.infer<typeof repoInfo>;

export async function readSource(
  name: Provider,
  value: Connection,
  signal: AbortSignal,
  probeWebUi = true,
) {
  if (isSlot(name)) throw Error("Invalid source");
  const dir =
    process.env.DENATLAS_PERSONAL === "true"
      ? "/app/tools/connectors"
      : join(process.cwd(), "../../tools/connectors");
  const args =
    name === "truenas"
      ? ["truenas.ts", "primary"]
      : name === "proxmox"
        ? ["proxmox.ts", "primary"]
        : name === "network"
          ? ["network.ts", "primary"]
          : ["cli.ts", name, "primary"];
  const prefix = name.toUpperCase();
  const { stdout } = await promisify(execFile)(process.execPath, args, {
    cwd: dir,
    timeout: 120000,
    signal,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      NODE_ENV: "production",
      DENATLAS_PROBE_WEBUI: probeWebUi ? "true" : "false",
      [prefix + "_USERNAME"]: value.username || undefined,
      [prefix + "_ALLOW_HTTP"]: value.lan ? "true" : undefined,
      [prefix + "_ORIGIN"]: value.origin || undefined,
      ["DENATLAS_" + prefix + "_TOKEN"]: value.key,
      JSON_PATH: value.detail,
      NETWORK_SUBNETS: name === "network" ? value.origin : undefined,
      NETWORK_PORTS: name === "network" ? value.detail : undefined,
      TRUENAS_DATASETS: JSON.stringify(
        value.detail
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    },
  });
  const record = z.strictObject({
    source: z.literal(name + ":primary"),
    externalId: z.string().min(1).max(512),
    was: z.string().min(1).max(512).optional(),
    text: z.string().min(1).max(32000),
    repo: repoInfo.optional(),
  });
  return stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => record.parse(JSON.parse(line)));
}
