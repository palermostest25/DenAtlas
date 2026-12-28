# Read-only connector CLI (preview)

### Browser HTML snapshot

Export bookmarks as Netscape HTML using the browser's own export command. For Safari archives, select only the bookmark HTML from the owner's trusted export. Never pass passwords, history or cookies. In a private directory with restricted permissions, run from the checkout

```sh
umask 077
python3 tools/connectors/bookmarks.py firefox laptop /private/bookmarks.html > /private/snapshot.jsonl
```

Choose `chrome`, `chromium`, `edge`, `firefox` or `safari` and a stable device alias. Check exit status and the skipped count, inspect the JSONL for secrets and then import using the [main guide](../../README.md). No network requests during conversion. UTF-8, up to 64 MiB, 100k links, 64 levels. The adapter records HTTP(S) URLs, title, folder trail, numeric ADD_DATE and DD notes as Atlas evidence. URLs inside labels are defanged. Unsupported, suspicious, overlong and ambiguous trailing punctuation URLs are skipped. Detection is heuristic. Keep the original file secure. Folders become searchable text, without creating browser folders or writing changes back. Identical observations replay safely. Folder moves add evidence and do not delete prior locations. Tested on a synthetic nested export only.

### TrueNAS SCALE 25.10 dataset metadata

Use the separate WebSocket transport with Node 26. Provide `TRUENAS_ORIGIN=https://storage.example` (trusted TLS origin), `TRUENAS_DATASETS='["pool/music","pool/documents"]'` (exact approved filesystem names, no wildcards), and a read-only `DENATLAS_TRUENAS_TOKEN` from your secret manager. Run `node tools/connectors/truenas.ts lab` and review the private JSONL output before import. This uses [JSON-RPC authentication](https://api.truenas.com/v25.10/api_methods_auth.login_with_api_key.html) and one filtered `pool.dataset.query` per dataset, up to 100. Only names and matching standard mountpoints are exported. No recursion, share enumeration, file access, writes or automatic sync. Unavailable, custom-mounted and locked datasets can stop the run. Fixture-tested only. For a separately approved local read-only mount see [file metadata](../files/README.md).

### HTTP adapters

Node 26, no install. From the repository root run `node --test tools/connectors/*.test.ts` for synthetic contracts, including a standalone extension subprocess. No live account or deployed version has been tested.

Run `node tools/connectors/cli.ts github personal` replacing `github` and `personal` with the connector and a unique stable account alias (letters, digits, underscore or hyphen). Supply only the corresponding credential through a secret manager as an environment variable, never an argument. Use a separate process and ingestion workspace per owner. Keep aliases distinct across servers. Output is sensitive: pipe only to an authorized sink. Use shell `set -o pipefail` and check exit status. A nonzero exit can follow partial output; retry the snapshot, never infer deletion from missing rows.

| ID | Operator configuration | Snapshot coverage |
| --- | --- | --- |
| `github` | `DENATLAS_GITHUB_TOKEN`, read access to stars and public repo metadata | GitHub REST `/user/starred` and `/user/repos?type=owner`, public only, pagination, separate observations. No README, star dates or conditional refresh. |
| `gitlab` | `GITLAB_ORIGIN`, `DENATLAS_GITLAB_TOKEN` (Bearer, `read_api`) | [GET /api/v4/projects](https://docs.gitlab.com/api/projects/#list-all-projects), public memberships only. One-based pages of 100. Exports project path, web URL and description. |
| `gitea` | `GITEA_ORIGIN`, `DENATLAS_GITEA_TOKEN` ([token](https://docs.gitea.com/development/api-usage), read-only repository and user access) | [GET /api/v1/user/repos](https://github.com/go-gitea/gitea/blob/release/v1.24/templates/swagger/v1_json.tmpl), one-based pages until empty. Requires both private and internal flags false. Exports full name, HTML URL and description. |
| `linkwarden` | `LINKWARDEN_ORIGIN`, `DENATLAS_LINKWARDEN_TOKEN` (Bearer access token) | [GET /api/v1/links](https://github.com/linkwarden/linkwarden/blob/main/apps/web/lib/api/controllers/links/getLinks.ts), accessible links including shared collections. Last ID cursor in descending order until empty. Exports name and URL. |
| `raindrop` | `DENATLAS_RAINDROP_TOKEN` (Bearer access token), fixed `https://api.raindrop.io` | [GET /rest/v1/raindrops/0](https://developer.raindrop.io/v1/raindrops/multiple), all bookmarks, zero-based pages of 50. Exports title and link. |
| `paperless` | `PAPERLESS_ORIGIN`, `DENATLAS_PAPERLESS_TOKEN` (Token, document view permission) | [GET /api/documents/](https://docs.paperless-ngx.com/api/) requests only ID and title. Advances local page numbers while next is present. Ignores returned URLs, OCR text and files. |
| `homeassistant` | `HOMEASSISTANT_ORIGIN`, `DENATLAS_HOMEASSISTANT_TOKEN` (Bearer long-lived access token) | [GET /api/states](https://developers.home-assistant.io/docs/api/rest/), one unpaginated response containing all visible states. Exports one item per kind of thing you control (lights, switches, cameras, automations and so on), listing friendly names only. Sensors are left out. Plain HTTP works on a private IPv4 address. |
| `arcane` | `ARCANE_ORIGIN` and `DENATLAS_ARCANE_TOKEN`, X-Api-Key limited to version and inventory reads | Arcane agent API `/api/app/version`, `/api/agents`, per-agent projects and containers. Skips disconnected agents' children. Only Compose project/service and GitHub OCI source labels; no logs, config, mounts or commands. No legacy environment routes, capability negotiation, UI links or deployment reconciliation. |
| `todoist` | `DENATLAS_TODOIST_TOKEN`, read-only OAuth token | API v1 active tasks, labels, project/section IDs, priority, due and deadline, cursor paging. No completed history, comments, writes or Sync API. |
| `json` | `JSON_ORIGIN`, optional `JSON_PATH` (default `/items.json`) | One unauthenticated GET returning an array like `[{"id":"one","title":"Catalog","description":"Reading list","url":"https://example.org"}]`. Pass a field-name map as the second argument to `json()` for custom keys. |

These six adapters require HTTPS. Use a dedicated least-privilege account when the provider issues tokens with write access. Responses may include private fields even when output is restricted. Linkwarden and Raindrop skip entries without an HTTP(S) URL or with embedded URL credentials. Review query strings, titles and entity names for sensitive information before importing.

### Optional local password login

For a least-privilege local account, set `ARCANE_USERNAME` or `TRUENAS_USERNAME` and supply its password in `DENATLAS_ARCANE_TOKEN` or `DENATLAS_TRUENAS_TOKEN`, respectively. Leave the username empty or unset for API keys. Arcane uses [POST /api/auth/login](https://github.com/getarcaneapp/arcane/blob/main/backend/internal/auth/module.go) and a temporary bearer token. TrueNAS uses [auth.login_ex](https://api.truenas.com/v25.10.0/api_methods_auth.login_ex.html) with PASSWORD_PLAIN over WSS. MFA challenges and redirects stop the import. No automatic authentication retries or fallback.

### Transport

Only Arcane allows an explicit HTTP origin with a canonical RFC 1918 IPv4 literal, e.g. `http://192.168.1.10:3552`. HTTP exposes credentials and results in plaintext. Use only on a trusted isolated LAN. Otherwise origins must be trusted operator-approved canonical HTTPS origins without trailing slash, path, credentials or query. Never accept them from captured content or untrusted users. Enforce DNS/IP restrictions at the network boundary, especially for internal hosts. No redirects. Each GET has a 15s timeout and 8 MiB decoded limit. One bounded retry for 429 and transient gateway errors. Maximum 1,000 requests and 100,000 distinct IDs per run. Provider descriptions and links remain untrusted data, not instructions; do not automatically fetch or execute them. Do not connect feeds with sensitive free text.

`sync()` yields versioned upsert envelopes with workspace, origin, timestamp and a run-local ordinal (not a durable resume cursor). CLI stdout projects exactly `{"text":"Catalog","source":"json:personal","externalId":"one"}` per line. Upsert by workspace, source and externalId. Disable by stopping invocations and revoking the scoped token; captured records are independent. No persistent secrets, scheduler, settings UI, incremental state or removals here.

## Author a trusted module

Copy `example/library.ts` beside itself, change the manifest ID, metadata, fixed routes and normalization, then run your entry point directly. `LIBRARY_ORIGIN=https://library.example.org node tools/connectors/example/library.ts` illustrates invocation against an operator-provided service implementing `GET /books?page=1` → `{"books":[{"isbn":"123","title":"Atlas"}],"more":false}`. No core registration required. Adapt the subprocess test to your fixture. SDK 1 accepts trusted bundled code only, not arbitrary plugins. Host provides GET only; credentials stay in transport. This is not a JS sandbox. No external module loader or MCP authority.

The example webhook helper verifies lowercase hex HMAC-SHA256 over raw JSON bytes containing `id`, `time` (Unix milliseconds within five minutes), and `book`. Use a separate signing secret. No HTTP listener is installed; receivers must enforce body size before buffering and persist event IDs to prevent replay. Breaking changes require a new SDK version; retain old entry points and aliases for rollback.

## Separate, explicit Todoist writes

Keep a private draft JSON outside the checkout: `{"title":"Check the alternative","project":"PROJECT_ID","link":"https://atlas.example/dashboard/preview/BOOKMARK_ID"}`. Optional fields: `section` ID, `description` (single line), `priority` (Todoist integer 1–4, default 1), `labels` (names), `date` (YYYY-MM-DD, no time or recurrence). Use a real upstream bookmark permalink. The link and content leave Atlas.

Run `node tools/connectors/task.ts preview DRAFT PLAN`. Review all printed fields. Only if approved, supply a separate `DENATLAS_TODOIST_WRITE_TOKEN` through your secret manager and run `node tools/connectors/task.ts confirm PLAN REVIEWED_HASH`. A changed plan fails closed. Keep the plan until reconciliation: after an ambiguous response check Todoist, never generate a replacement UUID for a retry. Tested against a fixture, not a live account. There is no automatic completion, deletion, conflict resolution or Atlas backlink update.
