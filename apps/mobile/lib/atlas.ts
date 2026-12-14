import { z } from "zod";
import type { Settings } from "./settings";
import { buildApiHeaders } from "./utils";

export const captureSchema = z.object({
  text: z.string(),
  why: z.string().optional(),
  requestId: z.uuid(),
});
const recordSchema = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().nullable(),
  text: z.string(),
  source: z.string(),
  createdAt: z.string(),
  why: z.string().nullable(),
  receiptId: z.string().nullable(),
  observations: z.number(),
});
const receiptSchema = z.object({
  receiptId: z.string(),
  tasks: z.array(z.string()),
  count: z.number(),
});
export type AtlasRecord = z.infer<typeof recordSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export class AtlasError extends Error {}

export function atlasClient(
  settings: Pick<Settings, "address" | "apiKey" | "customHeaders">,
) {
  const endpoint = `${settings.address.replace(/\/+$/, "")}/api/atlas`;
  async function request(
    method: "GET" | "POST" | "DELETE",
    options: { query?: string; body?: object; signal?: AbortSignal },
  ) {
    if (!settings.apiKey) throw new Error();
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, 20000);
    options.signal?.addEventListener("abort", abort);
    try {
      const response = await fetch(endpoint + (options.query ?? ""), {
        method,
        signal: controller.signal,
        headers: {
          ...buildApiHeaders(settings.apiKey, settings.customHeaders),
          ...(options.body && { "Content-Type": "application/json" }),
        },
        body: JSON.stringify(options.body),
      });
      const data: unknown = await response.json();
      if (!response.ok)
        throw new AtlasError(z.object({ error: z.string() }).parse(data).error);
      return data;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    }
  }
  return {
    async search(query: string, signal: AbortSignal) {
      const data = await request("GET", {
        query: `?q=${encodeURIComponent(query)}`,
        signal,
      });
      return z.object({ records: z.array(recordSchema) }).parse(data).records;
    },
    async capture(body: z.infer<typeof captureSchema>) {
      return receiptSchema.parse(await request("POST", { body }));
    },
    async undo(receiptId: string) {
      z.object({ ok: z.literal(true) }).parse(
        await request("DELETE", { body: { receiptId } }),
      );
    },
  };
}
