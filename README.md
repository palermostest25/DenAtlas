# DenAtlas

Save links and notes, then find them again with the context you saved. Search works without an AI account.

## Start with Docker Compose

Save [compose.yaml](https://raw.githubusercontent.com/palermostest25/DenAtlas/main/compose.yaml) in an empty directory and run

```sh
docker compose up -d
```

Open **[localhost:8080](http://localhost:8080)** on the Docker host. Create the owner account. Registration closes automatically. Choose **Open my atlas** to start immediately or configure services on **DenAtlas setup**. You can return to setup from Home.

- **Home search** stays local while typing. Enable AI in setup and press Enter or **Ask AI** to submit a question. The selected models receive your question and matching snippets for cited answers. Keep personal scope to exclude connected sources. Secret filtering is best effort. Use local search for sensitive material.
- **AI routing** supports CLIProxyAPI, OpenRouter and compatible chat endpoints. Load models, enter an ID or let **Choose best** rank the catalog. It cannot check your balance. Add alternate models and up to two backup connections for outages and quota errors. Backups can receive the same data and incur charges. Select `openrouter/free` for free routing. OpenRouter Auto can use paid models.
- **Todoist** connects in one tap from setup. Ask DenAtlas, or a connected app such as Claude, to add, find or tick off to-dos. Open to-dos stay in Todoist unless you turn on [auto-import](docs/todoist.md), which saves what a to-do is about when you move it to a section or label you chose, then ticks it off. What you have ticked off is saved into the atlas as context with every sync, except anything that mentions a password. Putting a to-do back removes it again.
- **One item per project**: the same tool saved as a link, a star, a to-do and a container shows up once, with every source kept. Tell DenAtlas what you think of it, and ask “how many homelab related things have I not deployed?” for exact numbers, with or without AI. Your existing library is only grouped after you look it over in **Settings → Organisation**. [How it works](docs/organisation.md).
- **GitHub stars** can follow your atlas: turn on **Star what you save** under GitHub in setup, and every repository saved here gets a star on your account.
- **Connections** imports GitHub, GitLab, Gitea, Arcane, TrueNAS dataset metadata, Linkwarden, Raindrop.io, Paperless-ngx, Home Assistant and JSON feeds. Arcane and TrueNAS also accept a username and password where MFA is not required. Prefer HTTPS and read-only keys. Save a connection, then choose **Import now** to read a snapshot. Changing an endpoint requires entering its key again. Removing a connection retains imported records.
- **Use DenAtlas in Claude, ChatGPT or Gemini** connects the app over MCP to search, add, edit, delete, organise and sync by chatting. DenAtlas needs a public HTTPS address on port 443, set as `NEXTAUTH_URL`. For Claude, choose **Add to Claude** in setup, sign in and choose **Allow**; it then works in the phone app too. For Claude Code, run `claude mcp add --transport http denatlas https://your-address/api/mcp`, then sign in with `/mcp`. Setup has the steps for [ChatGPT](https://chatgpt.com/plugins), where custom servers are web only and depend on your plan, and for Gemini, where Google limits them to personal accounts in the US. Text that an app looks up is sent to its maker, within your evidence setting. Disconnect it in setup at any time.
- **Apps** for Windows, Mac, Linux, Android, iPhone and iPad are on the [latest release](https://github.com/palermostest25/DenAtlas/releases/latest). On a computer, `Ctrl+Shift+Space` searches, asks or saves from anywhere. On a phone, save from any app's share button. Both keep what you save without a connection. [Which file to get](docs/clients.md).
- **Backup schedule and downloads** lets you schedule and download ZIPs with bookmark metadata and personal captures. Keep a copy off the host. To restore captures, extract `denatlas-captures.jsonl` and select it under **Restore captures**. Use **Import bookmarks** for the bookmark JSON.

## Storage and access

Compose creates a persistent Docker volume for this personal installation. Keep it when recreating containers. The database, attachments and generated secret live there. Connection keys are encrypted using that secret. Protect the whole volume. Downloadable ZIPs are unencrypted personal exports and exclude settings, conversations and attachments.

The default port is local to the Docker host. For a private HTTPS proxy on that host set `NEXTAUTH_URL` in Compose to its exact public origin before starting. Keep the first registration private. For an existing beta 1 installation follow the [previous deployment guide](README-legacy.md) and protect the original data directory. This Compose project starts with a separate volume.

Imports run on demand, with one connection per provider and an 8 MiB output limit. Service credentials and live endpoints require your own configuration. Container upgrades remain under your Docker administrator’s control.

Based on [Karakeep](https://github.com/karakeep-app/karakeep) by Localhost Labs Ltd, licensed under [AGPL-3.0](LICENSE). Provide [corresponding source](https://github.com/palermostest25/DenAtlas) including any modifications to users of network deployments.
