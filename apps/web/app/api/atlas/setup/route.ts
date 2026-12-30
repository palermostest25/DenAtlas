import { createContextFromRequest } from "@/server/api/client";
import { startLibrarian } from "@/server/atlasLibrarian";
import {
  best,
  complete,
  modelConfig,
  models,
  slots,
} from "@/server/atlasModels";
import {
  connection,
  isAllowedOrigin,
  provider,
  publicSettings,
  resolveConnection,
  routing,
  save,
  settings,
} from "@/server/atlasSetup";
import { setStarring, starStatus } from "@/server/atlasStars";
import { revokeTodoist } from "@/server/atlasTodoist";
import { ensureAutoSync, importSingleSource } from "@/server/atlasSync";
import { z } from "zod";

import { capture } from "@karakeep/db/atlas";
import { restoreDecision } from "@karakeep/db/atlasBackup";
import config from "@karakeep/shared/config";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";
import { decisionSchema } from "@karakeep/shared/types/atlasDecisions";

function reply(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function setup(request: Request) {
  const { auth, user, db } = await createContextFromRequest(request);
  if (
    auth?.type !== "session" ||
    user?.role !== "admin" ||
    request.headers.has("authorization")
  )
    return reply({}, 403);
  try {
    if (request.method === "GET") return reply(publicSettings(user.id));
    if (getReadOnlyModeError(config) || !isAllowedOrigin(request))
      return reply({}, 403);
    const size = Number(request.headers.get("content-length"));
    if (
      !size ||
      size > 512000 ||
      request.headers.get("content-type") !== "application/json"
    )
      return reply({}, 400);
    const body = z
      .discriminatedUnion("action", [
        z.strictObject({
          action: z.enum(["models", "test"]),
          name: z.enum(slots),
          value: connection,
        }),
        z.strictObject({
          action: z.literal("restore"),
          records: z
            .array(
              z.union([
                decisionSchema,
                z.strictObject({
                  requestId: z.uuid(),
                  text: z.string().max(32000),
                  why: z.string().max(2000).optional(),
                  source: z.string().min(1).max(128),
                  externalId: z.string().min(1).max(512).optional(),
                  account: z.string().max(128).optional(),
                  createdAt: z.iso.datetime(),
                }),
              ]),
            )
            .min(1)
            .max(100),
        }),
        z.strictObject({
          action: z.literal("save"),
          name: provider,
          value: connection,
        }),
        z.strictObject({
          action: z.literal("stars"),
          /** Left out to only ask how it's going. */
          on: z.boolean().optional(),
          token: z.string().trim().max(255).default(""),
        }),
        z.strictObject({
          action: z.enum(["remove", "import"]),
          name: provider,
        }),
      ])
      .parse(await request.json());
    if (body.action === "models" || body.action === "test") {
      const value = resolveConnection(settings(user.id), body.name, body.value);
      const config = modelConfig(value);
      if (!config) return reply({}, 400);
      const pref = value.options?.preference ?? "quality";
      const ids =
        body.action === "models" || config.model === "auto"
          ? await models(config, request.signal, true)
          : [];
      const preferred = best(ids, pref, config.host);
      if (body.action === "models") return reply({ ids, preferred });
      const model = config.model === "auto" ? preferred : config.model;
      if (!model) return reply({}, 400);
      const start = Date.now();
      await complete(
        { ...config, model },
        "Reply with OK.",
        "Connection test",
        AbortSignal.any([request.signal, AbortSignal.timeout(25000)]),
        256,
      );
      return reply({ model, elapsed: Date.now() - start });
    }
    if (body.action === "stars") {
      const refused =
        body.on === undefined
          ? null
          : await setStarring(db.$client, user.id, body.on, body.token);
      return reply({ ...starStatus(db.$client, user.id), refused });
    }
    if (body.action === "restore") {
      for (const line of body.records) {
        if ("decision" in line) {
          restoreDecision(db.$client, user.id, line);
          continue;
        }
        const { createdAt, ...record } = line;
        capture(db.$client, user.id, record, createdAt);
      }
      return reply({ count: body.records.length });
    }
    if (body.action === "import") {
      const value = settings(user.id)[body.name];
      if (!value) return reply({}, 409);
      const result = await importSingleSource(
        db.$client,
        user.id,
        body.name,
        request.signal,
      );
      const { targets, prefs } = routing(user.id);
      if (prefs.ingest && targets.length)
        startLibrarian(db.$client, user.id, targets, prefs);
      ensureAutoSync(db.$client, user.id);
      return reply({ count: result.total, added: result.added });
    }
    if (body.action === "remove" && body.name === "todoist")
      await revokeTodoist(user.id).catch(() => undefined);
    save(user.id, body.name, body.action === "save" ? body.value : null);
    ensureAutoSync(db.$client, user.id);
    return reply(publicSettings(user.id));
  } catch {
    return reply({}, 400);
  }
}
export { setup as GET, setup as POST };
