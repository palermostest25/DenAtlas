import { createContextFromRequest } from "@/server/api/client";
import { handleAtlasRequest } from "@/server/atlasApi";

async function handle(request: Request) {
  return handleAtlasRequest(request, await createContextFromRequest(request));
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
