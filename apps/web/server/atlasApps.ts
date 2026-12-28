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
// these apps: a made-up client can't direct the owner's access anywhere else.
const APP_REDIRECTS: [name: string, redirect: RegExp][] = [
  [
    "ChatGPT",
    /^https:\/\/chatgpt\.com\/(connector_platform_oauth_redirect|connector\/oauth\/[\w-]+)$/,
  ],
  ["Claude", /^https:\/\/claude\.(ai|com)\/api\/mcp\/auth_callback$/],
  // Google passes sign-ins on to whichever project the path names. Only Gemini's
  // own start with "user_bound_", which a project's id can't.
  [
    "Gemini",
    /^https:\/\/oauth-redirect(-sandbox|-test)?\.googleusercontent\.com\/[ar]\/user_bound_[\w-]+$/,
  ],
];
// Claude Code listens on the owner's own computer. Any app could ask for that
// address, so it's only accepted from the document Anthropic hosts.
const LOOPBACK_REDIRECT =
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/callback$/;

export function isAllowedAppRedirect(uri: string) {
  return APP_REDIRECTS.some(([, redirect]) => redirect.test(uri));
}

/** Names an app by where it signs in, since it can call itself anything. */
export function appName(redirectUri: string) {
  if (LOOPBACK_REDIRECT.test(redirectUri)) return "Claude Code";
  return APP_REDIRECTS.find(([, redirect]) => redirect.test(redirectUri))?.[0];
}

// ChatGPT and Claude can also identify themselves with a document they host,
// instead of registering. Only their own documents are ever fetched.
const CLIENT_DOCUMENTS = [
  /^https:\/\/chatgpt\.com\/oauth\/([\w-]+\/)?client\.json$/,
  /^https:\/\/claude\.ai\/oauth\/mcp-oauth-client-metadata(\/confidential_client)?$/,
  /^https:\/\/claude\.ai\/oauth\/claude-code-client-metadata$/,
];

export function isAllowedClientDocument(url: string) {
  return CLIENT_DOCUMENTS.some((document) => document.test(url));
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

/** The name of a registered app, or undefined if it isn't one we know. */
export async function registeredAppName(clientId: string) {
  const client = await db.query.oauthClients.findFirst({
    columns: { redirectUris: true },
    where: eq(oauthClients.clientId, clientId),
  });
  return client && storedAppName(client.redirectUris);
}

function storedAppName(redirectUris: string) {
  const [first] = JSON.parse(redirectUris) as string[];
  return first === undefined ? undefined : appName(first);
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
      redirectUris: oauthClients.redirectUris,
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
  return rows.map(({ redirectUris, ...row }) => ({
    ...row,
    name: storedAppName(redirectUris) ?? null,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  }));
}

/**
 * Ends an app's access at once. Its registration stays, because apps reuse
 * it when the owner connects again.
 */
export async function disconnectApp(userId: string, clientId: string) {
  for (const table of [oauthAccessTokens, oauthRefreshTokens, oauthConsents])
    await db
      .delete(table)
      .where(and(eq(table.userId, userId), eq(table.clientId, clientId)));
}
