import { createContextFromRequest } from "@/server/api/client";
import { isAllowedOrigin } from "@/server/atlasSetup";
import { TodoistError } from "@/server/atlasTodoist";
import {
  decisionSchema,
  disableImport,
  enableImport,
  importStatus,
  previewImport,
  previewText,
  reviewTask,
  saveConfig,
  syncNow,
} from "@/server/atlasTodoistImport";
import {
  applyRepair,
  listRepairs,
  planRepair,
  repairSchema,
  undoRepair,
} from "@/server/atlasTodoistRepair";
import { configSchema } from "@/server/atlasTodoistRules";
import { z } from "zod";

import config from "@karakeep/shared/config";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";

const taskId = z.string().min(1).max(64);
const evidenceId = z.number().int().positive();

const bodySchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.enum(["preview", "disable", "sync", "repairs"]),
  }),
  z.strictObject({ action: z.literal("config"), config: configSchema }),
  z.strictObject({
    action: z.literal("enable"),
    existing: z.enum(["include", "future"]),
  }),
  z.strictObject({
    action: z.literal("example"),
    title: z.string().max(500),
    description: z.string().max(4000),
    comments: z.array(z.string().max(2000)).max(20),
  }),
  z.strictObject({
    action: z.literal("save"),
    taskId,
    decision: decisionSchema,
  }),
  z.strictObject({ action: z.enum(["retry", "skip"]), taskId }),
  z.strictObject({ action: z.literal("plan"), evidenceId }),
  z.strictObject({ action: z.literal("repair"), repair: repairSchema }),
  z.strictObject({ action: z.literal("undo"), id: z.uuid() }),
]);

function reply(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/** Settings, previews and review for importing from Todoist. */
async function todoistImport(request: Request) {
  const { auth, user, db } = await createContextFromRequest(request);
  if (
    auth?.type !== "session" ||
    user?.role !== "admin" ||
    request.headers.has("authorization")
  )
    return reply({}, 403);
  const owner = user.id;
  try {
    if (request.method === "GET") return reply(await importStatus(db, owner));
    if (getReadOnlyModeError(config) || !isAllowedOrigin(request))
      return reply({}, 403);
    const text = await request.text();
    if (
      text.length > 1_000_000 ||
      request.headers.get("content-type") !== "application/json"
    )
      return reply({}, 400);
    const body = bodySchema.parse(JSON.parse(text));
    switch (body.action) {
      case "preview":
        return reply(await previewImport(db, owner));
      case "example":
        return reply(
          await previewText(db, owner, {
            title: body.title,
            description: body.description,
            comments: body.comments.map((text) => ({ text })),
          }),
        );
      case "config":
        saveConfig(db, owner, body.config);
        return reply({});
      case "enable":
        await enableImport(db, owner, body.existing);
        return reply({});
      case "disable":
        disableImport(db, owner);
        return reply({});
      case "sync":
        return (await syncNow(db, owner)) ? reply({}) : reply({}, 409);
      case "save":
        return reviewTask(db, owner, body.taskId, {
          action: "save",
          decision: body.decision,
        })
          ? reply({})
          : reply({}, 404);
      case "retry":
      case "skip":
        return reviewTask(db, owner, body.taskId, { action: body.action })
          ? reply({})
          : reply({}, 404);
      case "repairs":
        return reply(listRepairs(db, owner));
      case "plan": {
        const plan = await planRepair(db, owner, body.evidenceId);
        return plan ? reply(plan) : reply({}, 404);
      }
      case "repair": {
        const id = await applyRepair(db, owner, body.repair);
        return id ? reply({ id }) : reply({}, 404);
      }
      case "undo": {
        const result = await undoRepair(db, owner, body.id);
        return result === "undone"
          ? reply({})
          : reply({}, result === "edited" ? 409 : 404);
      }
    }
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return reply({}, 400);
    if (error instanceof TodoistError) return reply({ code: error.code }, 502);
    // The message could hold part of a task, so only its kind is passed on.
    return reply({}, 500);
  }
}

export { todoistImport as GET, todoistImport as POST };
