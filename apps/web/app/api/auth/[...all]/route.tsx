import { logAppRequest } from "@/server/atlasAppLog";
import { auth } from "@/server/auth";

const APP_PATHS = /^\/api\/auth\/(oauth2|\.well-known)\//;

function handler(request: Request) {
  return APP_PATHS.test(new URL(request.url).pathname)
    ? logAppRequest(request, auth.handler)
    : auth.handler(request);
}

export { handler as GET, handler as POST };
