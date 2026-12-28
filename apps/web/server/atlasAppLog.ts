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

/**
 * Logs a request from a connected app, so a connection the app gives up on can
 * be explained. Tokens, codes and request bodies are never logged.
 */
export async function logAppRequest(
  request: Request,
  handle: (request: Request) => Promise<Response>,
) {
  const url = new URL(request.url);
  const response = await handle(request);
  const [error, reason] = await refusal(response);
  const details = {
    client: url.searchParams.get("client_id") ?? undefined,
    redirect: url.searchParams.get("redirect_uri") ?? undefined,
    error: error ?? undefined,
    reason: reason ?? undefined,
    agent: request.headers.get("user-agent")?.slice(0, 200),
  };
  logger.info(
    `[apps] ${request.method} ${url.pathname} ${response.status} ${JSON.stringify(details)}`,
  );
  return response;
}
