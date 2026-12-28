import { logAppRequest } from "@/server/atlasAppLog";
import { MCP_RESOURCE, MCP_SCOPES, OAUTH_ISSUER } from "@/server/atlasApps";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ path?: string[] }> },
) {
  const path = (await params).path?.join("/");
  if (path && path !== "api/mcp") return new Response(null, { status: 404 });
  return logAppRequest(request, async () =>
    Response.json(
      {
        resource: MCP_RESOURCE,
        resource_name: "DenAtlas",
        authorization_servers: [OAUTH_ISSUER],
        scopes_supported: MCP_SCOPES,
        bearer_methods_supported: ["header"],
      },
      { headers: { "Access-Control-Allow-Origin": "*" } },
    ),
  );
}
