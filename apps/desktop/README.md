# DenAtlas for desktop

A [Tauri 2](https://v2.tauri.app) app for Windows, macOS and Linux.

- **The main window is your server's web app**, so it always has every feature your server has.
- **Quick search** opens over any app with `Ctrl+Shift+Space` (`⌘⇧Space` on a Mac). Search, ask, save a link or a note, or add a to-do without leaving what you're doing.
- **Saving works offline.** It's written to this computer first and sent when the server confirms it. What's still waiting is listed in Settings.
- It starts with the computer, waits in the tray, and updates itself while nothing is open.

## How it works

| File | What it does |
| --- | --- |
| `src/main.rs` | Windows, tray, shortcut and the commands the pages can call |
| `src/server.rs` | Requests to the server, and what's waiting to be saved |
| `src/settings.rs` | What it remembers: the server's address and the shortcut |
| `src/updates.rs` | Signed updates from the GitHub releases |
| `ui/` | The first page, quick search and settings, without a build step |

The sign-in stays in the main window's web view. Quick search borrows its cookies for each request, so there's no second password or key to store. `capabilities/` lists which window can call which command. The server's pages can call none.

The address must use `https://`, except on your home network. A self-signed certificate has to be trusted by the computer first.

On Linux with Wayland, apps can't register shortcuts. Add one in your desktop's keyboard settings that runs `denatlas --quick`.

## Building

Needs Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
cargo test
cargo run
npx @tauri-apps/cli@2.13.1 build
```

`.github/workflows/desktop.yml` builds all three systems. For a release, download its artifacts and run `node release.mjs <artifacts> <output>`. It names the files and writes `latest.json`, which installed apps read from `main`. Commit that after the release's files are up. The update signing key is in the repository's secrets, and installed apps only accept updates signed with it.

The installers aren't signed with a paid Windows or Apple certificate, so both systems ask for confirmation the first time.
