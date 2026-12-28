import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createContextFromRequest } from "@/server/api/client";
import {
  finishTodoistLogin,
  startTodoistLogin,
  TODOIST_URL,
} from "@/server/atlasTodoist";

import serverConfig from "@karakeep/shared/config";
import logger from "@karakeep/shared/logger";
import { getReadOnlyModeError } from "@karakeep/shared/readOnlyMode";

const COOKIE = "atlas-todoist";

function go(path: string) {
  const response = NextResponse.redirect(new URL(path, serverConfig.publicUrl));
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/** Sends the owner to Todoist to allow DenAtlas, then saves what comes back. */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  // Todoist sends the owner back to the public address, so start from there too:
  // the browser keeps a separate sign-in for a home network address.
  const path = new URL(TODOIST_URL).pathname;
  if (
    !params.has("state") &&
    !params.has("start") &&
    request.headers.get("host") !== new URL(TODOIST_URL).host
  )
    return go(`${path}?start`);

  const { auth, user } = await createContextFromRequest(request);
  if (auth?.type !== "session")
    return go(`/signin?redirectUrl=${encodeURIComponent(path)}`);
  if (user?.role !== "admin" || getReadOnlyModeError(serverConfig))
    return go("/");

  try {
    if (params.has("state")) {
      const connected = await finishTodoistLogin(
        user.id,
        request.cookies.get(COOKIE)?.value ?? "",
        params.get("code") ?? "",
        params.get("state")!,
      );
      const response = go(
        `/admin/setup?todoist=${connected ? "connected" : "failed"}`,
      );
      response.cookies.delete({ name: COOKIE, path: "/api/atlas/todoist" });
      return response;
    }
    const { url, pending } = await startTodoistLogin();
    const response = go(url);
    response.cookies.set(COOKIE, pending, {
      httpOnly: true,
      sameSite: "lax",
      secure: serverConfig.publicUrl.startsWith("https:"),
      path: "/api/atlas/todoist",
      maxAge: 900,
    });
    return response;
  } catch (error) {
    logger.error(`[todoist] Connecting failed: ${error}`);
    return go("/admin/setup?todoist=failed");
  }
}
