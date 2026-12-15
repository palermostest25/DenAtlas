import { createHash } from "node:crypto";
import { createContextFromRequest } from "@/server/api/client";
import {
  connection,
  provider,
  publicSettings,
  resolveConnection,
  readSource,
  routing,
  save,
  settings,
} from "@/server/atlasSetup";
import { startLibrarian } from "@/server/atlasLibrarian";
import {
  models,
  modelConfig,
  slots,
  best,
  complete,
} from "@/server/atlasModels";
import { z } from "zod";

import { capture } from "@karakeep/db/atlas";
import config from "@karakeep/shared/config";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";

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
    if (
      getReadOnlyModeError(config) ||
      request.headers.get("origin") !== new URL(config.publicUrl).origin
    )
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
              z.strictObject({
                requestId: z.uuid(),
                text: z.string().max(32000),
                why: z.string().max(2000).optional(),
                source: z.string().min(1).max(128),
                externalId: z.string().min(1).max(512).optional(),
                account: z.string().max(128).optional(),
                createdAt: z.iso.datetime(),
              }),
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
    if (body.action === "restore") {
      for (const { createdAt, ...record } of body.records)
        capture(db.$client, user.id, record, createdAt);
      return reply({ count: body.records.length });
    }
    if (body.action === "import") {
      const value = settings(user.id)[body.name];
      if (!value) return reply({}, 409);
      const items = await readSource(body.name, value, request.signal);
      for (const item of items) {
        const requestId = createHash("sha256")
          .update(JSON.stringify([item.source, item.externalId, item.text]))
          .digest("hex");
        capture(db.$client, user.id, {
          ...item,
          requestId:
            requestId.slice(0, 8) +
            "-" +
            requestId.slice(8, 12) +
            "-8" +
            requestId.slice(13, 16) +
            "-a" +
            requestId.slice(17, 20) +
            "-" +
            requestId.slice(20, 32),
        });
      }
      const { targets, prefs } = routing(user.id);
      if (prefs.ingest && targets.length)
        startLibrarian(db.$client, user.id, targets, prefs);
      return reply({ count: items.length });
    }
    save(user.id, body.name, body.action === "save" ? body.value : null);
    return reply(publicSettings(user.id));
  } catch {
    return reply({}, 400);
  }
}
export { setup as GET, setup as POST };
