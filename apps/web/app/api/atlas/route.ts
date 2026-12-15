import { createContextFromRequest } from "@/server/api/client";
import { modelConfig, summarize } from "@/server/atlasAssistant";
import { settings } from "@/server/atlasSetup";
import { z } from "zod";

import {
  capture,
  CaptureError,
  history,
  recall,
  undo,
} from "@karakeep/db/atlas";
import serverConfig from "@karakeep/shared/config";
import {
  clearConversation,
  conversation,
  rememberTurn,
} from "@karakeep/db/assistant";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";
import { apiKeyScopesGrantScope } from "@karakeep/shared/types/apiKeys";

const input = z.strictObject({
  requestId: z.uuid(),
  text: z.string().max(32000),
  why: z.string().trim().max(2000).optional(),
  source: z.string().trim().min(1).max(128).optional(),
  externalId: z.string().min(1).max(512).optional(),
  account: z.string().trim().min(1).max(128).optional(),
});

function reply(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function handle(request: Request) {
  const { auth, user, db } = await createContextFromRequest(request);
  if (
    !user ||
    !auth ||
    (request.headers.has("authorization") && auth.type !== "apiKey")
  )
    return reply({ error: "Sign in again." }, 401);
  const read = request.method === "GET";
  const assistant = new URL(request.url).searchParams.has("conversation");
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
  if (read) {
    if (assistant) {
      const config =
        user.role === "admin" ? modelConfig(settings(user.id).assistant) : null;
      return reply({
        turns: conversation(db.$client, user.id),
        provider: config ? { host: config.host, model: config.model } : null,
      });
    }
    const entity = new URL(request.url).searchParams.get("history");
    if (entity) {
      if (!/^[a-f0-9]{64}$/.test(entity))
        return reply({ error: "Invalid record ID." }, 400);
      return reply({ observations: history(db.$client, user.id, entity) });
    }
    const query = new URL(request.url).searchParams.get("q") ?? "";
    if (query.length > 512) return reply({ error: "Query too long." }, 400);
    const bookmarks =
      auth.type !== "apiKey" ||
      apiKeyScopesGrantScope(auth.scopes, "bookmarks:read");
    return reply({ records: recall(db.$client, user.id, query, bookmarks) });
  }
  if (
    auth.type !== "apiKey" &&
    request.headers.get("origin") !== new URL(serverConfig.publicUrl).origin
  )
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
    if (size > 160000) {
      await reader.cancel();
      return reply({ error: "Payload too large." }, 413);
    }
    chunks.push(value);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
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
      const config =
        user.role === "admin" ? modelConfig(settings(user.id).assistant) : null;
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
      const citations = chosen.map((item) => ({
        id: item.receiptId ? item.receiptId + ":" + item.id : item.id,
        title: item.title.slice(0, 120),
        text: item.text.slice(0, 600),
        why: item.why?.slice(0, 300) ?? null,
        source: item.source,
        url: item.url,
        createdAt: item.createdAt,
      }));
      const answer = selected.length
        ? await summarize(question, citations, request.signal, config)
        : null;
      const turn = {
        question,
        citations,
        answer,
        model: selected.length ? (config?.model ?? null) : null,
      };
      if (!request.signal.aborted) rememberTurn(db.$client, user.id, turn);
      return reply(turn);
    }
    if (request.method === "DELETE") {
      const { receiptId } = z.strictObject({ receiptId: z.uuid() }).parse(body);
      undo(db.$client, user.id, receiptId);
      return reply({ ok: true });
    }
    return reply(capture(db.$client, user.id, input.parse(body)));
  } catch (error) {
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

export { handle as GET, handle as POST, handle as DELETE };
