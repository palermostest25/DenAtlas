# Apps

Everything is on the [latest release](https://github.com/palermostest25/DenAtlas/releases/latest). Each app asks for your server's address and the same sign-in as on the web.

| App | Get it | Updates |
| --- | --- | --- |
| Windows | `DenAtlas-windows-setup.exe` | By itself |
| Mac (Intel and Apple silicon) | `DenAtlas-mac.dmg`, then drag it to Applications | By itself |
| Linux | `DenAtlas-linux.AppImage`, or `DenAtlas-linux.deb` for Debian and Ubuntu | AppImage by itself, `.deb` by installing the next one |
| Android 8 or later | `DenAtlas-android.apk` | Install the next one over it |
| iPhone and iPad (iOS 17 or later) | `DenAtlas-ios-unsigned.ipa`, signed with your own Apple ID by [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io) | Sideload the next one |

The builds don't have a paid Apple or Microsoft certificate, so the first time you open one:

- **Windows:** choose **More info → Run anyway**.
- **Mac:** open it once, then choose **System Settings → Privacy & Security → Open Anyway**.
- **Android:** allow your browser or file manager to install apps.

Compare a download with `SHA256SUMS` if you want to be sure of it.

## What they do

| | Desktop | Android | iPhone and iPad |
| --- | --- | --- | --- |
| Search, and ask questions | ✓ | ✓ | ✓ |
| Exact counts, with filters and follow-ups | ✓ | ✓ | ✓ |
| What you think of things, with undo | ✓ | ✓ | ✓ |
| Whether something is deployed at home | ✓ | ✓ | ✓ |
| Save from anywhere | `Ctrl+Shift+Space`, `⌘⇧Space` on a Mac | Share button | Share button, Siri and Shortcuts |
| Save without a connection | ✓ | ✓ | ✓ |
| Add to your Todoist list | ✓ | ✓ | ✓ |
| Set up the server | ✓ | Opens the web | Opens the web |

The desktop app's main window is your server's web app, so it has everything the web has. [More about the desktop app](../apps/desktop/README.md).

What you save without a connection stays on the device until the server confirms it. The desktop and Android apps send it by themselves. On iPhone and iPad it's sent the next time you open DenAtlas.

The phone apps keep your password in the Android Keystore or the iOS keychain. The desktop app only keeps the web app's session.

A home server with a self-made certificate works on the phones when **Trust my home network** is on. That only covers addresses such as `192.168.1.10`. On a computer, trust the certificate in the system first.

## Coming from an older version

- **Android before 1.4:** uninstall it first. Those builds were each signed with a different key, and Android refuses to install one over another. From 1.4 on, updates install over each other.
- **Desktop before 1.4:** uninstall it. The new app is a different program, and doesn't use an API key.

## Building them

| App | Folder | Workflow |
| --- | --- | --- |
| Desktop | `apps/desktop` | `desktop.yml` |
| Android | `apps/android` | `android.yml` |
| iPhone and iPad | `apps/ios` | `ios.yml`, which also uses the app in a simulator and keeps screenshots |
| Browser extension | `apps/browser-extension` | `extension.yml` |

An Android release needs the signing key in the `ANDROID_KEYSTORE` (base64) and `ANDROID_KEYSTORE_PASSWORD` secrets. A build without it is signed with a key for trying things out.
