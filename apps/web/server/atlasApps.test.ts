import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomUUID,
} from "node:crypto";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { getInMemoryDB } from "@karakeep/db/drizzle";
import {
  oauthAccessTokens,
  oauthClients,
  oauthConsents,
  users,
} from "@karakeep/db/schema";

const BASE_URL = "https://atlas.test";
const RESOURCE = `${BASE_URL}/api/mcp`;
const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
const VERIFIER = "a-long-enough-code-verifier-for-pkce-0123456789";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

// What ChatGPT publishes at https://chatgpt.com/oauth/client.json, with a key
// that this test can sign with.
const CLIENT_DOCUMENT = "https://chatgpt.com/oauth/client.json";
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const CLIENT_FILES: Record<string, unknown> = {
  [CLIENT_DOCUMENT]: {
    client_id: CLIENT_DOCUMENT,
    client_uri: "https://chatgpt.com/",
    client_ip_ranges_uri: "https://openai.com/chatgpt-connectors-oauth.json",
    redirect_uris: [REDIRECT],
    client_name: "ChatGPT",
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    grant_types: [
      "authorization_code",
      "refresh_token",
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    ],
    response_types: ["code"],
    token_endpoint_auth_signing_alg: "RS256",
    jwks_uri: "https://chatgpt.com/oauth/jwks.json",
  },
  // As published on 2026-12-28.
  "https://claude.ai/oauth/mcp-oauth-client-metadata": {
    client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    client_name: "Claude",
    client_uri: "https://claude.ai",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    grant_types: [
      "authorization_code",
      "refresh_token",
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    ],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
  "https://claude.ai/oauth/claude-code-client-metadata": {
    client_id: "https://claude.ai/oauth/claude-code-client-metadata",
    client_name: "Claude Code",
    client_uri: "https://claude.ai",
    redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    application_type: "native",
    token_endpoint_auth_method: "none",
  },
  "https://chatgpt.com/oauth/jwks.json": {
    keys: [
      {
        ...publicKey.export({ format: "jwk" }),
        kid: "test",
        use: "sig",
        alg: "RS256",
      },
    ],
  },
};

function signedProof(key = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const content = `${encode({ alg: "RS256", kid: "test", typ: "JWT" })}.${encode(
    {
      iss: CLIENT_DOCUMENT,
      sub: CLIENT_DOCUMENT,
      aud: `${BASE_URL}/api/auth/oauth2/token`,
      jti: randomUUID(),
      iat: now,
      exp: now + 60,
    },
  )}`;
  const signature = createSign("RSA-SHA256")
    .update(content)
    .sign(key, "base64url");
  return {
    client_assertion_type:
      "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    client_assertion: `${content}.${signature}`,
  };
}

async function setup() {
  vi.resetModules();
  vi.stubEnv("DATA_DIR", path.join(os.tmpdir(), "denatlas-apps-test"));
  vi.stubEnv("NEXTAUTH_URL", BASE_URL);
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-test-secret-test-secret");
  const db = getInMemoryDB(true);
  vi.doMock("@karakeep/db", () => ({ db }));
  vi.doMock("@karakeep/trpc/email", () => ({}));
  const fetchDocument = vi.fn(async (url: string | URL | Request) =>
    Response.json(CLIENT_FILES[String(url)] ?? {}),
  );
  vi.doMock("@better-auth/cimd/node", () => ({
    fetchClientMetadataResource: fetchDocument,
  }));

  const { auth } = await import("./auth");
  const mcp = await import("@/app/api/mcp/route");
  const apps = await import("./atlasApps");

  function post(url: string, body: unknown, cookie?: string) {
    return auth.handler(
      new Request(`${BASE_URL}/api/auth${url}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  }

  async function register(redirect = REDIRECT, extra = {}) {
    return post("/oauth2/register", {
      client_name: "ChatGPT",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...extra,
    });
  }

  function authorize(
    clientId: string,
    cookie?: string,
    extra: Record<string, string> = {},
  ) {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      scope: "atlas:read atlas:readwrite offline_access",
      state: "state-1",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      resource: RESOURCE,
      ...extra,
    });
    if (!query.get("resource")) query.delete("resource");
    return auth.handler(
      new Request(`${BASE_URL}/api/auth/oauth2/authorize?${query}`, {
        headers: { Accept: "text/html", ...(cookie ? { Cookie: cookie } : {}) },
      }),
    );
  }

  function token(fields: Record<string, string>) {
    const body = new URLSearchParams({ resource: RESOURCE, ...fields });
    if (!body.get("resource")) body.delete("resource");
    return auth.handler(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      }),
    );
  }

  async function signUp(email: string) {
    const response = await post("/sign-up/email", {
      name: "Owner",
      email,
      password: "correct-horse",
    });
    expect(response.status).toBe(200);
    return response.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  }

  /** Runs the whole flow the way ChatGPT and the owner's browser do. */
  async function connect(
    cookie: string,
    scope?: string,
    app?: {
      clientId: string;
      proof?: () => Record<string, string>;
      redirect?: string;
      resource?: string;
    },
  ) {
    const redirect = app?.redirect ?? REDIRECT;
    const resource = app?.resource ?? RESOURCE;
    const clientId: string =
      app?.clientId ?? (await (await register()).json()).client_id;
    const start = await authorize(clientId, cookie, {
      redirect_uri: redirect,
      resource,
      ...(scope ? { scope } : {}),
    });
    const consentUrl = new URL(start.headers.get("location")!, BASE_URL);
    expect(consentUrl.pathname).toBe("/connect");
    const consent = await post(
      "/oauth2/consent",
      { accept: true, oauth_query: consentUrl.search.slice(1) },
      cookie,
    );
    expect(consent.status).toBe(200);
    const back = new URL((await consent.json()).url);
    const response = await token({
      grant_type: "authorization_code",
      client_id: clientId,
      code: back.searchParams.get("code")!,
      code_verifier: VERIFIER,
      redirect_uri: redirect,
      resource,
      ...app?.proof?.(),
    });
    expect(response.status).toBe(200);
    return { clientId, back, tokens: await response.json() };
  }

  async function rpc(accessToken: string | null, method: string, params = {}) {
    const response = await mcp.POST(
      new Request(RESOURCE, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-11-25",
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    const text = await response.text();
    const data = /^data: (.+)$/m.exec(text)?.[1] ?? text;
    return { response, body: JSON.parse(data) };
  }

  async function call(accessToken: string, name: string, args = {}) {
    const { body } = await rpc(accessToken, "tools/call", {
      name,
      arguments: args,
    });
    const text: string = body.result.content[0].text;
    return body.result.isError ? { error: text } : JSON.parse(text);
  }

  return {
    db,
    fetchDocument,
    apps,
    register,
    authorize,
    token,
    signUp,
    connect,
    rpc,
    call,
  };
}

let env: Awaited<ReturnType<typeof setup>>;

describe("apps connected over MCP", () => {
  beforeEach(async () => {
    env = await setup();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  test("points a caller without a valid token at the sign-in metadata", async () => {
    for (const token of [null, "made-up"]) {
      const { response } = await env.rpc(token, "tools/list");
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain(
        `resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource/api/mcp"`,
      );
    }
    const { GET: resource } =
      await import("@/app/.well-known/oauth-protected-resource/[[...path]]/route");
    const document = await (
      await resource(new Request(BASE_URL), {
        params: Promise.resolve({ path: ["api", "mcp"] }),
      })
    ).json();
    expect(document).toMatchObject({
      resource: RESOURCE,
      authorization_servers: [`${BASE_URL}/api/auth`],
    });
    const { GET: server } =
      await import("@/app/.well-known/oauth-authorization-server/api/auth/route");
    const metadata = await (
      await server(
        new Request(
          `${BASE_URL}/.well-known/oauth-authorization-server/api/auth`,
        ),
      )
    ).json();
    expect(metadata).toMatchObject({
      issuer: `${BASE_URL}/api/auth`,
      registration_endpoint: `${BASE_URL}/api/auth/oauth2/register`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
  });

  test("only registers apps that return to an app we know", async () => {
    expect((await env.register()).ok).toBe(true);
    expect(
      (await env.register("https://chatgpt.com/connector/oauth/abc-1_2")).ok,
    ).toBe(true);
    for (const host of ["claude.ai", "claude.com"])
      expect(
        (await env.register(`https://${host}/api/mcp/auth_callback`)).ok,
      ).toBe(true);
    for (const uri of [
      "https://claude.ai.evil.test/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callback?next=https://evil.test",
      "https://claude.ai/share/anything",
      "http://localhost/callback",
      "http://127.0.0.1:3118/callback",
      "https://oauth-redirect.googleusercontent.com/r/someone-elses-project",
      "https://oauth-redirect.googleusercontent.com/r/user_bound_a/../evil",
      "https://oauth-redirect-evil.googleusercontent.com/r/user_bound_a",
      "https://evil.test/connector_platform_oauth_redirect",
      "https://chatgpt.com.evil.test/connector_platform_oauth_redirect",
      "https://chatgpt.com/share/anything",
      "https://chatgpt.com/connector/oauth/a?next=https://evil.test",
      "http://chatgpt.com/connector_platform_oauth_redirect",
    ])
      expect((await env.register(uri)).status).toBe(400);
  });

  test("connects ChatGPT by the document it hosts", async () => {
    const cookie = await env.signUp("a@example.com");
    const { clientId, tokens } = await env.connect(cookie, undefined, {
      clientId: CLIENT_DOCUMENT,
      proof: signedProof,
    });
    expect((await env.rpc(tokens.access_token, "tools/list")).response.ok).toBe(
      true,
    );
    const refresh = (proof: Record<string, string>) =>
      env.token({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: tokens.refresh_token,
        ...proof,
      });
    const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect((await refresh({})).ok).toBe(false);
    expect((await refresh(signedProof(stranger.privateKey))).ok).toBe(false);
    expect((await refresh(signedProof())).status).toBe(200);
    const [owner] = await env.db.select().from(users);
    expect(await env.apps.connectedApps(owner.id)).toMatchObject([
      { clientId: CLIENT_DOCUMENT, name: "ChatGPT" },
    ]);
  });

  test("connects Claude and Claude Code by the documents they host", async () => {
    const cookie = await env.signUp("a@example.com");
    const claude = await env.connect(cookie, undefined, {
      clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
      redirect: "https://claude.ai/api/mcp/auth_callback",
    });
    // Claude Code picks a free port each time.
    const code = await env.connect(cookie, undefined, {
      clientId: "https://claude.ai/oauth/claude-code-client-metadata",
      redirect: "http://localhost:3118/callback",
    });
    expect(code.back.origin).toBe("http://localhost:3118");
    const { saved } = await env.call(
      claude.tokens.access_token,
      "add_to_atlas",
      { text: "Sourdough https://bread.example/starter" },
    );
    expect(saved[0].source).toBe("Claude");
    const [owner] = await env.db.select().from(users);
    expect(
      (await env.apps.connectedApps(owner.id)).map((app) => app.name).sort(),
    ).toEqual(["Claude", "Claude Code"]);
  });

  test("connects Gemini, which registers with a secret and names no resource", async () => {
    const hosts = ["", "-sandbox", "-test"].map(
      (kind) => `https://oauth-redirect${kind}.googleusercontent.com`,
    );
    const redirects = ["r", "a"].flatMap((path) =>
      hosts.map((host) => `${host}/${path}/user_bound_custom-mcp-1a2b`),
    );
    const registered = await env.register(redirects[0], {
      client_name: "Not what it says",
      redirect_uris: redirects,
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(registered.status).toBe(201);
    const { client_id, client_secret } = await registered.json();
    const { tokens } = await env.connect(
      await env.signUp("a@example.com"),
      undefined,
      {
        clientId: client_id,
        redirect: redirects[0],
        resource: "",
        proof: () => ({ client_secret }),
      },
    );
    const refreshed = await env.token({
      grant_type: "refresh_token",
      client_id,
      client_secret,
      refresh_token: tokens.refresh_token,
      resource: "",
    });
    expect(refreshed.status).toBe(200);
    const { access_token } = await refreshed.json();
    expect((await env.rpc(access_token, "tools/list")).response.status).toBe(
      200,
    );
    const [owner] = await env.db.select().from(users);
    expect(await env.apps.connectedApps(owner.id)).toMatchObject([
      { name: "Gemini" },
    ]);
  });

  test("never fetches a document from anywhere else", async () => {
    const cookie = await env.signUp("a@example.com");
    for (const url of [
      "https://evil.test/oauth/client.json",
      "https://claude.ai/share/client.json",
      "https://claude.ai.evil.test/oauth/mcp-oauth-client-metadata",
      "https://chatgpt.com.evil.test/oauth/client.json",
      "https://chatgpt.com/share/client.json",
      "https://chatgpt.com/oauth/client.json?x=1",
    ]) {
      const response = await env.authorize(url, cookie);
      expect(response.headers.get("location") ?? "").not.toContain("/connect");
    }
    expect(env.fetchDocument).not.toHaveBeenCalled();
  });

  test("logs refusals without anything secret", async () => {
    const { default: logger } = await import("@karakeep/shared/logger");
    const log = vi.spyOn(logger, "info");
    const { POST } = await import("@/app/api/auth/[...all]/route");
    await POST(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: "unknown",
          refresh_token: "a-secret-token",
        }),
      }),
    );
    await env.rpc("another-secret", "tools/list");
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("POST /api/auth/oauth2/token 4");
    expect(lines[1]).toContain('POST /api/mcp 401 {"error":"invalid_token"');
    expect(lines.join()).not.toContain("secret");
  });

  test("keeps a bounded number of unapproved registrations", async () => {
    const connected = await env.connect(await env.signUp("a@example.com"));
    for (let i = 0; i < 55; i++) await env.register();
    const clients = await env.db.select().from(oauthClients);
    expect(clients).toHaveLength(51);
    expect(clients.map((c) => c.clientId)).toContain(connected.clientId);
  });

  test("asks for a sign-in first, and needs consent and PKCE", async () => {
    const { client_id } = await (await env.register()).json();
    const start = await env.authorize(client_id);
    expect(start.headers.get("location")).toMatch(/^\/signin\?.*sig=/);

    const cookie = await env.signUp("a@example.com");
    const noPkce = await env.authorize(client_id, cookie, {
      code_challenge: "",
      code_challenge_method: "",
    });
    expect(noPkce.headers.get("location") ?? "").not.toContain("code=");

    const { back } = await env.connect(cookie);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("state-1");
    expect(back.searchParams.get("iss")).toBe(`${BASE_URL}/api/auth`);
  });

  test("stores tokens hashed and refreshes them", async () => {
    const { clientId, tokens } = await env.connect(
      await env.signUp("a@example.com"),
    );
    const [stored] = await env.db.select().from(oauthAccessTokens);
    expect(stored.token).not.toBe(tokens.access_token);
    const refreshed = await env.token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: tokens.refresh_token,
    });
    expect(refreshed.status).toBe(200);
    const next = await refreshed.json();
    expect((await env.rpc(next.access_token, "tools/list")).response.ok).toBe(
      true,
    );
  });

  test("rejects expired tokens and tokens for another audience", async () => {
    const { tokens } = await env.connect(await env.signUp("a@example.com"));
    const status = async () =>
      (await env.rpc(tokens.access_token, "tools/list")).response.status;
    expect(await status()).toBe(200);
    await env.db
      .update(oauthAccessTokens)
      .set({ resources: JSON.stringify(["https://elsewhere.test"]) });
    expect(await status()).toBe(401);
    await env.db.update(oauthAccessTokens).set({
      resources: JSON.stringify([RESOURCE]),
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(await status()).toBe(401);
  });

  test("disconnecting ends access at once", async () => {
    const { clientId, tokens } = await env.connect(
      await env.signUp("a@example.com"),
    );
    const [owner] = await env.db.select().from(users);
    expect(await env.apps.connectedApps(owner.id)).toMatchObject([
      { clientId, name: "ChatGPT", lastUsedAt: expect.any(String) },
    ]);
    await env.apps.disconnectApp(owner.id, clientId);
    expect(await env.apps.connectedApps(owner.id)).toEqual([]);
    expect(
      (await env.rpc(tokens.access_token, "tools/list")).response.status,
    ).toBe(401);
    expect(
      (
        await env.token({
          grant_type: "refresh_token",
          client_id: clientId,
          refresh_token: tokens.refresh_token,
        })
      ).ok,
    ).toBe(false);
    expect(await env.db.select().from(oauthConsents)).toEqual([]);
  });

  test("is for the owner only", async () => {
    await env.signUp("a@example.com");
    const { tokens } = await env.connect(await env.signUp("b@example.com"));
    const { response } = await env.rpc(tokens.access_token, "tools/list");
    expect(response.status).toBe(403);
  });

  test("marks which tools change things", async () => {
    const { tokens } = await env.connect(await env.signUp("a@example.com"));
    const { body } = await env.rpc(tokens.access_token, "tools/list");
    const tools = body.result.tools as {
      name: string;
      annotations: { readOnlyHint?: boolean; destructiveHint?: boolean };
    }[];
    const names = (test: (t: (typeof tools)[number]) => unknown) =>
      tools.filter(test).map((t) => t.name);
    expect(names((t) => t.annotations.readOnlyHint)).toEqual([
      "search_atlas",
      "get_atlas_item",
      "count_atlas",
      "atlas_overview",
    ]);
    expect(names((t) => t.annotations.destructiveHint)).toEqual([
      "rate_atlas_item",
      "edit_atlas_item",
      "delete_atlas_item",
      "organise_atlas",
    ]);
  });

  test("adds, finds, edits and deletes an item", async () => {
    const { tokens } = await env.connect(await env.signUp("a@example.com"));
    const call = env.call.bind(null, tokens.access_token);
    const text = "Sourdough starter guide https://bread.example/starter";
    const { saved } = await call("add_to_atlas", { text });
    expect(saved).toHaveLength(1);
    expect(saved[0].source).toBe("ChatGPT");
    const again = await call("add_to_atlas", { text });
    expect(again.saved[0].itemId).toBe(saved[0].itemId);

    const { itemId } = saved[0];
    await call("edit_atlas_item", { itemId, title: "Bread", tags: ["baking"] });
    const found = await call("search_atlas", { tags: ["baking"] });
    expect(found.items).toMatchObject([
      { itemId, title: "Bread", url: "https://bread.example/starter" },
    ]);
    expect(await call("get_atlas_item", { itemId })).toMatchObject({
      title: "Bread",
      savedWith: [],
    });
    expect(await call("atlas_overview")).toMatchObject({ totalItems: 1 });
    expect(await call("delete_atlas_item", { itemId })).toMatchObject({
      deleted: true,
    });
    expect(await call("get_atlas_item", { itemId })).toHaveProperty("error");
  });

  test("won't delete items saved together without confirmation", async () => {
    const { tokens } = await env.connect(await env.signUp("a@example.com"));
    const call = env.call.bind(null, tokens.access_token);
    const { saved } = await call("add_to_atlas", {
      text: "Read https://one.example/a\nRead https://two.example/b",
    });
    expect(saved.length).toBeGreaterThan(1);
    const { itemId } = saved[0];
    const refused = await call("delete_atlas_item", { itemId });
    expect(refused).toMatchObject({ deleted: false });
    expect(refused.savedWith).toHaveLength(saved.length - 1);
    await call("delete_atlas_item", { itemId, deleteTogether: true });
    expect((await call("search_atlas")).totalMatched).toBe(0);
  });

  test("deletes every copy of an item", async () => {
    const { tokens } = await env.connect(await env.signUp("a@example.com"));
    const call = env.call.bind(null, tokens.access_token);
    await call("add_to_atlas", { text: "Old title https://one.example/a" });
    const { saved } = await call("add_to_atlas", {
      text: "New title https://one.example/a",
    });
    await call("delete_atlas_item", { itemId: saved[0].itemId });
    expect((await call("search_atlas")).totalMatched).toBe(0);
  });

  test("a read-only grant can't write", async () => {
    const { tokens } = await env.connect(
      await env.signUp("a@example.com"),
      "atlas:read offline_access",
    );
    const denied = await env.call(tokens.access_token, "add_to_atlas", {
      text: "Nope",
    });
    expect(denied.error).toContain("permission");
    expect(
      (await env.call(tokens.access_token, "search_atlas")).totalMatched,
    ).toBe(0);
  });

  test("keeps infrastructure items out unless the owner shares them", async () => {
    const { tokens } = await env.connect(await env.signUp("a@example.com"));
    const [owner] = await env.db
      .select()
      .from(users)
      .where(eq(users.email, "a@example.com"));
    const { capture } = await import("@karakeep/db/atlas");
    capture(env.db.$client, owner.id, {
      requestId: crypto.randomUUID(),
      text: "Router admin https://192.168.1.1/",
      source: "network:lan",
    });
    const found = await env.call(tokens.access_token, "search_atlas", {
      query: "router",
    });
    expect(found.items).toEqual([]);
    expect(found.totalMatched).toBe(0);
    expect(found.hidden).toContain("Evidence to share");
  });
});
