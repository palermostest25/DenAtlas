import { logAppRequest } from "@/server/atlasAppLog";
import { MCP_RESOURCE_METADATA, MCP_SCOPES } from "@/server/atlasApps";
import { serveAtlasMcp } from "@/server/atlasMcp";
import { verifyAppToken } from "@/server/auth";
import { getClientIp } from "@/server/clientIp";
import { eq } from "drizzle-orm";

import { db } from "@karakeep/db";
import { users } from "@karakeep/db/schema";

function refuse(status: 401 | 403, error: string, description: string) {
  return Response.json(
    { error, error_description: description },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        // Tells the assistant where to send the owner to sign in.
        "WWW-Authenticate": `Bearer resource_metadata="${MCP_RESOURCE_METADATA}", scope="${MCP_SCOPES.join(" ")}", error="${error}", error_description="${description}"`,
      },
    },
  );
}

async function serve(request: Request) {
  const token = /^Bearer (\S+)$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  const app = token ? await verifyAppToken(token) : null;
  if (!app) return refuse(401, "invalid_token", "Connect to DenAtlas first");
  const user = await db.query.users.findFirst({
    where: eq(users.id, app.userId),
  });
  if (user?.role !== "admin")
    return refuse(403, "insufficient_scope", "Only the owner can connect apps");
  const scopes = (["atlas:read", "atlas:readwrite"] as const).filter((scope) =>
    app.scopes.includes(scope),
  );
  if (!scopes.length)
    return refuse(403, "insufficient_scope", "DenAtlas access was not granted");

  return serveAtlasMcp(
    request,
    {
      user,
      db,
      req: { ip: getClientIp(request.headers) },
      auth: {
        type: "apiKey",
        keyId: app.clientId,
        scopes: [...scopes, "bookmarks:read"],
      },
    },
    app.clientId,
  );
}

function handle(request: Request) {
  return logAppRequest(request, serve);
}

export { handle as GET, handle as POST, handle as DELETE };
