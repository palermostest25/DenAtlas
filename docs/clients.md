# DenAtlas beta clients

Use a test account on a trusted HTTPS server. Download from the [prerelease](https://github.com/palermostest25/DenAtlas/releases/tag/v0.1.0-beta.1) and compare the SHA-256 of each file with SHA256SUMS. These are developer builds with no trusted publisher signature or store distribution. Leave OS security protections enabled. Build from reviewed source if your OS blocks installation.

| Client | Install | Coverage and verification |
| --- | --- | --- |
| Web | [Linux Compose](../deploy/INSTALL.md) | Capture, recall, history, undo, task suggestions, local assistant and optional summaries. Chromium home and assistant checked with seeded data at 390, 768 and 1440 CSS pixels in both themes. |
| Linux amd64 | On Debian 13 with Secret Service, run `sudo apt install ./DenAtlas-linux-amd64.deb`, then `denatlas-desktop`. Requires glibc 2.41+. | Tk capture, encrypted offline queue, recall, details, source links. Virtual display smoke test only. |
| Windows x64 | Use the per-user setup EXE or extract the entire portable ZIP, then open DenAtlas/DenAtlas.exe. | Same desktop client, build and unit tests only. No Authenticode. |
| macOS arm64 / x64 | Select the matching DMG, open and copy DenAtlas.app to Applications if permitted. | Same client, build and unit tests only. No Developer ID or notarization. |
| iOS simulator | On a Mac with Xcode, boot a compatible simulator, extract DenAtlas-simulator.zip with `ditto -x -k DenAtlas-simulator.zip .`, then `xcrun simctl install booted DenAtlas.app`. | React Native Home opens Atlas capture, search, receipt undo and single-item retry. Build only. No device IPA. |
| Android | For the test-key APK only, use an authorized disposable arm64 or x86_64 emulator with `adb install DenAtlas-android-test.apk`. AAB is a build artifact and cannot be installed directly. | Same mobile features. No production signature. Never use the shared debug key for trusted upgrades. |
| Chrome / Firefox | Extract each ZIP separately. Load the Chrome directory through Developer mode → Load unpacked. For Firefox use about:debugging → This Firefox → Load Temporary Add-on and select manifest.json. | Extension archives built and checked. Existing bookmark saver only. No store signature or continuous tree synchronization verified. |

Desktop uses [OS credential storage](../apps/desktop/README.md) and a dedicated `atlas:readwrite` key. Add `bookmarks:read` only for legacy recall. Mobile uses the existing server sign-in flow. Native clients lack complete assistant, editing and tablet parity. No real device, live keychain, mobile offline recovery, accessibility or automatic client upgrade qualification.

## Building with owner credentials

Use a clean checkout of the release and `pnpm install --frozen-lockfile`. Confirm the owner controls the app identifiers before provisioning. Keep signing keys in platform credential stores or private CI secrets.

- iOS on macOS with Xcode and CocoaPods, from apps/mobile run `pnpm exec expo prebuild --platform ios`. Open the generated workspace in Xcode. Select the owner's Team, unique bundle ID and matching profiles for each target under Signing & Capabilities. Run on a registered device or Product → Archive → Distribute App → Development for registered test devices. Simulator binaries cannot be signed into device builds.
- Android with JDK 17 and Android SDK, from apps/mobile run `pnpm exec expo prebuild --platform android`. Open android in Android Studio, choose Build → Generate Signed Bundle / APK, select app, the owner's keystore, alias and release variant. Verify the output with `apksigner verify --verbose --print-certs` for an APK or `jarsigner -verify` for a bundle. Retain the original key for future releases.
- Desktop build commands are in the [client workflow](../.github/workflows/extension.yml). For Windows use the owner's certificate in the Windows store and `signtool sign /a /fd SHA256 /tr TIMESTAMP_URL /td SHA256 dist\DenAtlas\DenAtlas.exe` before packaging. From a fresh staging directory containing the PyInstaller DenAtlas folder run `python /path/to/apps/desktop/package-windows.py` with NSIS 3 on PATH. Sign the resulting setup EXE separately. On macOS supply the Developer ID Application identity to PyInstaller via `--codesign-identity`, verify the bundle using `codesign --verify --deep --strict`, sign the DMG with that identity, then use `xcrun notarytool submit DenAtlas.dmg --keychain-profile PROFILE --wait` and after acceptance `xcrun stapler staple DenAtlas.dmg`. Owner signing procedures remain untested.
