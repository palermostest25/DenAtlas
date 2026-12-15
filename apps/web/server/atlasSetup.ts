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

export const provider = z.enum([
  "assistant",
  "github",
  "todoist",
  "arcane",
  "truenas",
  "json",
]);
export type Provider = z.infer<typeof provider>;
export const connection = z.strictObject({
  origin: z.string().trim().max(512).default(""),
  detail: z.string().trim().max(2048).default(""),
  key: z
    .string()
    .trim()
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

export function save(owner: string, name: Provider, value: Connection | null) {
  const current = settings(owner);
  if (value) {
    const previous = current[name];
    if (name === "github" || name === "todoist") value.origin = "";
    else {
      const url = new URL(value.origin);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (name !== "assistant" && url.pathname !== "/")
      )
        throw Error("Invalid HTTPS address");
      value.origin = url.href.replace(/\/$/, "");
    }
    if (name === "json") {
      if (!/^\/[\w-]+(?:\/[\w-]+)*(?:\.json)?$/.test(value.detail))
        throw Error("Invalid path");
      value.key = "";
    } else {
      if (!value.key && previous?.origin === value.origin)
        value.key = previous.key;
      if (!value.key) throw Error("Missing credential");
    }
    if ((name === "assistant" || name === "truenas") && !value.detail)
      throw Error("Missing detail");
    current[name] = value;
  } else delete current[name];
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

export function publicSettings(owner: string) {
  return Object.fromEntries(
    Object.entries(settings(owner)).map(([name, { origin, detail }]) => [
      name,
      { origin, detail },
    ]),
  );
}

export async function readSource(
  name: Provider,
  value: Connection,
  signal: AbortSignal,
) {
  if (name === "assistant") throw Error("Invalid source");
  const dir =
    process.env.DENATLAS_PERSONAL === "true"
      ? "/app/tools/connectors"
      : join(process.cwd(), "../../tools/connectors");
  const args =
    name === "truenas"
      ? ["truenas.ts", "primary"]
      : ["cli.ts", name, "primary"];
  const prefix = name.toUpperCase();
  const { stdout } = await promisify(execFile)(process.execPath, args, {
    cwd: dir,
    timeout: 90000,
    signal,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      NODE_ENV: "production",
      [prefix + "_ORIGIN"]: value.origin || undefined,
      ["DENATLAS_" + prefix + "_TOKEN"]: value.key,
      JSON_PATH: value.detail,
      TRUENAS_DATASETS: JSON.stringify(
        value.detail.split(",").map((s) => s.trim()),
      ),
    },
  });
  const record = z.strictObject({
    source: z.literal(name + ":primary"),
    externalId: z.string().min(1).max(512),
    text: z.string().min(1).max(32000),
  });
  return stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => record.parse(JSON.parse(line)));
}
