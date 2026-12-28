import { createContextFromRequest } from "@/server/api/client";
import { connectedApps, disconnectApp, MCP_RESOURCE } from "@/server/atlasApps";
import { isAllowedOrigin } from "@/server/atlasSetup";
import { z } from "zod";

import serverConfig from "@karakeep/shared/config";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";

function reply(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function handle(request: Request) {
  const { auth, user } = await createContextFromRequest(request);
  if (auth?.type !== "session" || user?.role !== "admin") return reply({}, 403);
  if (request.method === "DELETE") {
    if (getReadOnlyModeError(serverConfig) || !isAllowedOrigin(request))
      return reply({}, 403);
    const body = z
      .strictObject({ clientId: z.string().min(1).max(256) })
      .safeParse(await request.json().catch(() => null));
    if (!body.success) return reply({}, 400);
    await disconnectApp(user.id, body.data.clientId);
  }
  return reply({ url: MCP_RESOURCE, apps: await connectedApps(user.id) });
}

export { handle as GET, handle as DELETE };
