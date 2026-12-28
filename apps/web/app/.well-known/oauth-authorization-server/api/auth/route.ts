import { auth } from "@/server/auth";

export function GET(request: Request) {
  return auth.handler(request);
}
