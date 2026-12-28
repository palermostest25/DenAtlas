import { logAppRequest } from "@/server/atlasAppLog";
import { auth } from "@/server/auth";

export function GET(request: Request) {
  return logAppRequest(request, auth.handler);
}
