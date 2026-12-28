import { and, desc, eq, lt, max, notExists, sql } from "drizzle-orm";

import { db } from "@karakeep/db";
import {
  oauthAccessTokens,
  oauthClients,
  oauthConsents,
  oauthRefreshTokens,
} from "@karakeep/db/schema";
import serverConfig from "@karakeep/shared/config";

/** The MCP server's address, which is also the audience of its tokens. */
export const MCP_RESOURCE = `${serverConfig.publicUrl}/api/mcp`;
export const MCP_RESOURCE_METADATA = `${serverConfig.publicUrl}/.well-known/oauth-protected-resource/api/mcp`;
export const OAUTH_ISSUER = `${serverConfig.publicUrl}/api/auth`;
export const MCP_SCOPES = [
  "atlas:read",
  "atlas:readwrite",
  "offline_access",
] as const;

// Anyone can register an OAuth client, so sign-ins are only ever sent back to
// ChatGPT: a made-up client can't direct the owner's access anywhere else.
const REDIRECT_PATHS =
  /^\/(connector_platform_oauth_redirect|connector\/oauth\/[\w-]+)$/;

export function isAllowedAppRedirect(uri: unknown) {
  if (typeof uri !== "string") return false;
  try {
    const url = new URL(uri);
    return (
      url.origin === "https://chatgpt.com" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      REDIRECT_PATHS.test(url.pathname)
    );
  } catch {
    return false;
  }
}

// ChatGPT can also identify itself with a document it hosts, instead of
// registering. Only its own documents are ever fetched.
const CLIENT_DOCUMENT =
  /^https:\/\/chatgpt\.com\/oauth\/([\w-]+\/)?client\.json$/;

export function isAllowedClientDocument(url: string) {
  return CLIENT_DOCUMENT.test(url);
}

const MAX_UNUSED_CLIENTS = 50;

/** Registration is open, so keep only the latest clients nobody approved. */
export async function pruneUnusedClients() {
  const unused = await db
    .select({ id: oauthClients.id })
    .from(oauthClients)
    .where(
      notExists(
        db
          .select({ one: sql`1` })
          .from(oauthConsents)
          .where(eq(oauthConsents.clientId, oauthClients.clientId)),
      ),
    )
    .orderBy(desc(oauthClients.createdAt))
    .limit(1000)
    .offset(MAX_UNUSED_CLIENTS - 1);
  for (const { id } of unused)
    await db.delete(oauthClients).where(eq(oauthClients.id, id));
}

/** The OAuth provider never removes tokens it no longer accepts. */
export async function pruneExpiredTokens() {
  const now = new Date();
  await db
    .delete(oauthAccessTokens)
    .where(lt(oauthAccessTokens.expiresAt, now));
  await db
    .delete(oauthRefreshTokens)
    .where(lt(oauthRefreshTokens.expiresAt, now));
}

export interface ConnectedApp {
  clientId: string;
  name: string | null;
  connectedAt: string | null;
  lastUsedAt: string | null;
}

export async function connectedApps(userId: string): Promise<ConnectedApp[]> {
  const rows = await db
    .select({
      clientId: oauthConsents.clientId,
      name: oauthClients.name,
      connectedAt: oauthConsents.createdAt,
      lastUsedAt: max(oauthAccessTokens.createdAt),
    })
    .from(oauthConsents)
    .innerJoin(oauthClients, eq(oauthClients.clientId, oauthConsents.clientId))
    .leftJoin(
      oauthAccessTokens,
      and(
        eq(oauthAccessTokens.clientId, oauthConsents.clientId),
        eq(oauthAccessTokens.userId, oauthConsents.userId),
      ),
    )
    .where(eq(oauthConsents.userId, userId))
    .groupBy(oauthConsents.id);
  return rows.map((row) => ({
    ...row,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  }));
}

/**
 * Ends an app's access at once. Its registration stays, because ChatGPT reuses
 * it when the owner connects again.
 */
export async function disconnectApp(userId: string, clientId: string) {
  for (const table of [oauthAccessTokens, oauthRefreshTokens, oauthConsents])
    await db
      .delete(table)
      .where(and(eq(table.userId, userId), eq(table.clientId, clientId)));
}
