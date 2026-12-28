import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { z } from "zod";

export const slots = ["assistant", "backup", "reserve"] as const;
export type Slot = (typeof slots)[number];
export const isSlot = (name: string): name is Slot =>
  slots.some((slot) => slot === name);

export const options = z.strictObject({
  home: z.boolean().default(false),
  ingest: z.boolean().default(true),
  splitNotes: z.boolean().default(true),
  compactContext: z.boolean().default(true),
  schemaPlanning: z.boolean().default(true),
  autoTags: z.boolean().default(true),
  expand: z.boolean().default(true),
  citations: z.number().int().min(1).max(12).default(5),
  timeout: z.number().int().min(5).max(60).default(18),
  tokens: z.number().int().min(128).max(4096).default(700),
  style: z.enum(["brief", "detailed", "compare", "steps"]).default("brief"),
  scope: z.enum(["personal", "all", "manual"]).default("personal"),
  preference: z.enum(["quality", "speed", "free"]).default("quality"),
  fallback: z.boolean().default(true),
  additional: z.string().trim().max(256).default(""),
  instructions: z.string().trim().max(1000).default(""),
  organizeInstructions: z.string().trim().max(1000).default(""),
  syncHours: z.number().int().min(0).max(168).default(6),
  probeWebUi: z.boolean().default(true),
});
export type Options = z.output<typeof options>;
export interface Endpoint {
  origin: string;
  key: string;
  detail: string;
  options?: Options;
  lan?: boolean;
  anonymous?: boolean;
}
export interface Target {
  base: string;
  host: string;
  key: string;
  model: string;
  preference?: Options["preference"];
}
export function privateAddress(url: URL) {
  return (
    url.protocol === "http:" &&
    isIPv4(url.hostname) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)
  );
}
export function validBase(base: string, lan = false) {
  if (!URL.canParse(base)) return false;
  const url = new URL(base);
  return (
    (url.protocol === "https:" || (lan && privateAddress(url))) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}
export function modelConfig(saved?: Endpoint) {
  const base = saved?.origin ?? process.env.DENATLAS_MODEL_BASE;
  const model = saved?.detail ?? process.env.DENATLAS_MODEL;
  const key = saved?.key ?? process.env.DENATLAS_MODEL_KEY;
  if (
    !base ||
    !model ||
    (!key && !saved?.anonymous) ||
    !validBase(base, saved?.lan)
  )
    return null;
  return {
    base: base.replace(/\/+$/, ""),
    model,
    preference: saved?.options?.preference,
    key: key || "",
    host: new URL(base).host,
  };
}

/** Also works on JSON, where a line break is an escaped "n" before the word. */
export function sensitive(text: string) {
  return /(?:(?:\b|\\[nrt])(?:Bearer\s+|(?:password|api[_-]?key|token|key|secret|signature)\s*[:=]|(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,})|PRIVATE KEY|https?:\/\/[^/\s]+:[^/\s]+@)/i.test(
    text,
  );
}
class ProviderError extends Error {
  status: number;
  constructor(status: number) {
    super("Provider unavailable");
    this.status = status;
  }
}
async function request(
  target: Target,
  path: string,
  signal: AbortSignal,
  body?: unknown,
) {
  const response = await fetch(target.base + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    signal,
    headers: {
      "Content-Type": "application/json",
      ...(target.key ? { Authorization: "Bearer " + target.key } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ProviderError(response.status);
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > (body ? 262144 : 8388608)) {
      await reader.cancel();
      throw Error("Oversized response");
    }
    parts.push(value);
  }
  const result = JSON.parse(Buffer.concat(parts).toString("utf8"));
  if (result?.error) throw new ProviderError(Number(result.error.code));
  return result;
}
const cache = new Map<string, { until: number; ids: string[] }>();
const cooldown = new Map<string, number>();
function identity(target: Target) {
  return createHash("sha256")
    .update(JSON.stringify([target.base, target.key]))
    .digest("hex");
}
export async function models(
  target: Target,
  signal: AbortSignal,
  refresh = false,
) {
  const id = identity(target);
  const saved = cache.get(id);
  if (!refresh && saved && saved.until > Date.now()) return saved.ids;
  const data = await request(
    target,
    "/models",
    AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  );
  const ids = new Set<string>();
  for (const item of data.data ?? []) {
    const name = item?.id;
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 256 ||
      /[\r\n]/.test(name) ||
      (target.key && name.includes(target.key))
    )
      continue;
    if (
      /(?:embed|tts|whisper|rerank|moderation|nano-banana|tab_flash|tab_jump|auto-review|(?:^|[-/])(?:image|video|audio|dall-e|imagen|veo)(?:[-/]|$))/i.test(
        name,
      )
    )
      continue;
    const output = item.architecture?.output_modalities;
    if (Array.isArray(output) && !output.includes("text")) continue;
    ids.add(name);
    if (ids.size >= 3000) break;
  }
  const list = [...ids].sort();
  if (!list.length) throw Error("No chat models");
  if (cache.size >= 32) cache.clear();
  cache.set(id, { ids: list, until: Date.now() + 300000 });
  return list;
}
export function best(ids: string[], pref: Options["preference"], host: string) {
  if (host === "openrouter.ai" && pref !== "speed") {
    const route = pref === "free" ? "openrouter/free" : "openrouter/auto";
    if (ids.includes(route)) return route;
  }
  const candidates =
    pref === "free"
      ? ids.filter((id) => id.endsWith(":free") || id === "openrouter/free")
      : ids;
  const order =
    pref === "speed"
      ? [/flash-lite/i, /haiku/i, /flash/i, /mini/i, /fast/i]
      : [
          /^gpt-6\.3-astra$/i,
          /^claude-sonnet-5-5$/i,
          /sonnet/i,
          /^gpt-/i,
          /opus/i,
          /gemini.*pro/i,
          /flash/i,
        ];
  for (const pattern of order) {
    const found = candidates.find((id) => pattern.test(id));
    if (found) return found;
  }
  return candidates[0];
}
// Some models think before they answer, and that counts towards the limit too.
// Without room for it they can run out before writing a word.
const THINKING_TOKENS = 1500;

export async function complete(
  target: Target,
  system: string,
  payload: string,
  signal: AbortSignal,
  tokens: number,
) {
  const result = await request(target, "/chat/completions", signal, {
    model: target.model,
    max_tokens: tokens + THINKING_TOKENS,
    messages: [
      { role: "system", content: system },
      { role: "user", content: payload },
    ],
  });
  const answer: unknown = result.choices?.[0]?.message?.content;
  if (
    typeof answer !== "string" ||
    !answer.trim() ||
    answer.length > 20000 ||
    sensitive(answer) ||
    (target.key && answer.includes(target.key))
  )
    throw Error("Invalid answer");
  return answer.trim();
}
export async function route<T>(
  targets: Target[],
  opts: Options,
  signal: AbortSignal,
  run: (config: Target, signal: AbortSignal) => Promise<T | null>,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(75000)]);
  let attempts = 0;
  for (const target of opts.fallback ? targets : targets.slice(0, 1)) {
    if (deadline.aborted) break;
    const id = identity(target);
    let choices = [target.model];
    try {
      if (target.model === "auto") {
        const ids = await models(target, deadline);
        const preferred = best(
          ids,
          target.preference ?? opts.preference,
          target.host,
        );
        if (!preferred) continue;
        choices = [preferred];
        if (target.host !== "openrouter.ai") {
          const alternative = best(
            ids.filter((name) => name !== preferred),
            target.preference ?? opts.preference,
            target.host,
          );
          if (alternative) choices.push(alternative);
        }
      }
    } catch {
      continue;
    }
    if (target === targets[0] && opts.additional)
      choices.splice(1, 0, opts.additional);
    for (const model of new Set(
      opts.fallback ? choices : choices.slice(0, 1),
    )) {
      if (deadline.aborted || attempts >= 5) break;
      const key = id + ":" + model;
      if ((cooldown.get(key) ?? 0) > Date.now()) continue;
      attempts++;
      try {
        const value = await run(
          { ...target, model },
          AbortSignal.any([deadline, AbortSignal.timeout(opts.timeout * 1000)]),
        );
        if (value !== null)
          return {
            value,
            model,
            host: target.host,
            attempts,
            fallback: target !== targets[0] || model !== choices[0],
          };
      } catch (error) {
        if (cooldown.size > 1024) cooldown.clear();
        if (error instanceof ProviderError && [401, 403].includes(error.status))
          break;
        if (!signal.aborted)
          cooldown.set(
            key,
            Date.now() +
              (error instanceof ProviderError &&
              [402, 429].includes(error.status)
                ? 120000
                : 20000),
          );
      }
    }
  }
  return null;
}
