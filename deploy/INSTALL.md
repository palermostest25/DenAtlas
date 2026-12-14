# DenAtlas beta · evaluation install

Use a fresh directory on a dedicated Linux amd64 or arm64 host. Requirements: non-root account with Docker daemon access, Docker Compose v2 supporting `--wait`, local SSD with at least 4 GiB free, Python 3.12+, OpenSSL and a free loopback port 8080. Docker daemon access is privileged. Do not run the installer against an existing Karakeep installation. Use synthetic or non-sensitive data for evaluation. No `latest` or stable channel is published by this guide.

Verify `SHA256SUMS` from the GitHub prerelease before extracting the release tarball. These checksums detect damage but are not signatures. From the extracted `deploy` directory:

```sh
./denatlas install ghcr.io/palermostest25/denatlas@sha256:1543b40ae2b54e051ec91dce55e13788bac6fff8932d60987ab93206d427414a
```

Open `http://localhost:8080` on that machine or use an authenticated SSH forward to host loopback. Only allow trusted local access until setup is locked. Create the first account immediately and run `./denatlas lock` to close general registration. Confirm the sign-up form is unavailable. Check `docker compose ps` and `curl -fsS http://127.0.0.1:8080/api/health`. Repeating install keeps the existing configuration, not an upgrade. Protect `.env` and `data/` (including sessions, attachments and plaintext knowledge) and never commit or publish them. Do not export shell variables overriding `.env`.

For remote clients use a trusted HTTPS reverse proxy on the same host, set `NEXTAUTH_URL` in `.env` to the exact external origin without a trailing slash, then run `docker compose up -d --wait`. Keep `DISABLE_SIGNUPS=true`. Forward the original host and protocol, replace untrusted forwarding headers, enforce upload limits, rate-limit auth/API, avoid logging queries or credentials, and restrict outbound connections from workers. Never expose the Docker socket, `/data`, search ports or administrative tools. Keep backups and encryption keys outside the application. See [maintenance](MAINTENANCE.md). A host timer or cron, an escrowed key and an independently mounted target are required for unattended off-host protection. Stable updates are **not active** without separately provisioned signed manifests. Do not enable external image replacement.

For plain Compose, create `data/` owned by the configured non-root UID/GID, copy `.env.example` to a mode-0600 `.env`, generate a private random 32-byte hex secret locally and fill `NEXTAUTH_SECRET`. Temporarily set `DISABLE_SIGNUPS=false` only for private first registration. Run `docker compose config --quiet` and `docker compose up -d --wait`. Relative bind paths are project-local. An Arcane import would need the same environment, writable local path and loopback proxy; this has not been validated in Arcane. Do not mix Git-managed Compose with the host updater.

The image contains the web and worker processes. The minimal bundle uses local SQLite FTS, no external model, no headless Chrome, no Meilisearch and no NAS mounts. Some inherited Karakeep features require those optional services. Upstream documentation below the fork README is background, not instructions to replace this digest. Before any migration create a verified backup. Restore into a separate project instead of downgrading a database.
