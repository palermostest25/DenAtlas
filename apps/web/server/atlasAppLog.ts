import logger from "@karakeep/shared/logger";

/** Why a request was refused, from an OAuth error body or redirect. */
async function refusal(response: Response) {
  const location = response.headers.get("location");
  if (location) {
    const params = new URL(location, "http://localhost").searchParams;
    return [params.get("error"), params.get("error_description")];
  }
  if (response.ok) return [];
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  return [body?.error, body?.error_description ?? body?.message];
}

/** Which MCP method or tool an app called, without what it sent. */
async function calledMethod(request: Request) {
  if (
    request.method !== "POST" ||
    !new URL(request.url).pathname.endsWith("/mcp")
  )
    return undefined;
  const body = await request
    .clone()
    .json()
    .catch(() => null);
  const name = body?.method === "tools/call" ? body.params?.name : body?.method;
  return typeof name === "string" ? name.slice(0, 80) : undefined;
}

/**
 * Logs a request from a connected app, so a connection the app gives up on can
 * be explained. Tokens, codes and request bodies are never logged.
 */
export async function logAppRequest(
  request: Request,
  handle: (request: Request) => Promise<Response>,
) {
  const url = new URL(request.url);
  const call = await calledMethod(request);
  const response = await handle(request);
  const [error, reason] = await refusal(response);
  const details = {
    client: url.searchParams.get("client_id") ?? undefined,
    redirect: url.searchParams.get("redirect_uri") ?? undefined,
    error: error ?? undefined,
    reason: reason ?? undefined,
    call,
    agent: request.headers.get("user-agent")?.slice(0, 200),
  };
  logger.info(
    `[apps] ${request.method} ${url.pathname} ${response.status} ${JSON.stringify(details)}`,
  );
  return response;
}
