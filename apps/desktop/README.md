# DenAtlas desktop — developer preview

Standalone Python/Tk client, not a browser shortcut or Tauri bundle. Requires Python 3.11+ with Tk, a desktop session, and an unlocked OS credential store. On Debian install `python3-venv python3-tk` and a Secret Service provider such as GNOME Keyring. On Windows and macOS use Python with Tk and the built-in Credential Manager or Keychain.

From this directory:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest -v
.venv/bin/python main.py
```

On Windows use `py -3 -m venv .venv` and `.venv\Scripts\python.exe` instead of `.venv/bin/python`.

Enter your trusted HTTPS origin and a dedicated server-generated API key. Connect checks `GET /api/atlas?q=` before saving both values in the OS credential store. No plaintext credential fallback, redirects, HTTP or self-signed certificate bypass. Sign out removes the local credential and quits; revoke the key separately on the server.

- Ctrl+N focuses capture, Ctrl+Enter submits, Ctrl+F focuses search. Use Command on macOS. Import text inserts a UTF-8 note for review; it does not upload the file.
- Press Enter in search to recall records, select one for details and open its HTTP(S) source in the default browser. Tray quick capture restores the minimized window where supported. Closing exits.
- Captures are encrypted under `~/.denatlas` before submission. Retry pending explicitly after reconnecting. The same request UUID is reused until a receipt arrives. A failed item stops that batch. **Sync before changing or revoking the API key**: recovery requires the original server origin and exact key. Unsaved editor drafts are not queued.

Linux Xvfb smoke-tested with synthetic search and capture responses and a mock keyring. No live server, OS keyring, tray host, macOS or Windows runtime verification yet. See the [binary installation guide](../../docs/clients.md). No OIDC, global shortcuts, deep links, assistant, record editing, automatic updates or full theme parity yet.
