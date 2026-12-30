# DenAtlas qualification

- [x] Fork and upstream main matched at 78d02844d7157bec7182569a6af02ee1984c4cf8. Applied all 99 baseline SQL migrations to SQLite.
- [x] [Hosted image pipeline](https://github.com/palermostest25/DenAtlas/actions/runs/49423070295) built the amd64 and arm64 manifest at `sha256:1543b40ae2b54e051ec91dce55e13788bac6fff8932d60987ab93206d427414a` from `515d01b5a95ef2895c07a26a0554cf3ecbbcb307`. Anonymous manifest read verified. On amd64 the pipeline installed, signed up, captured, searched, undid, backed up and restored the session and receipt to a fresh Compose project, locked registration and restarted. Arm64 build only.
- [x] `node --import tsx --test tools/atlas.test.mjs tools/connectors/*.test.ts`: upstream seed migration, mixed capture/tasks, tenant separation, retry, undo, canonical observations, accounts, credential heuristics, 10k links replayed, fixture adapters, approved write contract. No live connectors. The three-source case uses Atlas observations, not the upstream importer.
- [x] Synthetic recall: 30/30 labelled positive queries in top five plus unknown-answer check. Node 26.15.0 Linux x64, Xeon E5-2658A v3, in-memory SQLite. One run: 3.709 s including 20k ingest/retry calls and queries, 117200 KiB process peak RSS, 10723328 database bytes. Curated aliases, not a general semantic benchmark. [200k-file test and limits](../tools/files/README.md).
- [x] Five file-index tests, seven maintenance and export tests (real encrypted SQLite and attachment restore, simulated Docker).
- [x] [Apps](clients.md): desktop used on Linux and Windows 11, and opened on a Mac. Android used on an Android 15 emulator. iPhone app used in a simulator by its own tests. No physical phones.
- [x] Seeded development server in Chromium. Verified login, capture, undo, keyboard search focus, persistent assistant question, reopen and clear. [Server CI](https://github.com/palermostest25/DenAtlas/actions/runs/49423077029).
- [ ] Cross-browser, physical tablet, device, accessibility and native signing gates.
- [ ] Live connector, model, Arcane installation and disaster recovery qualification.
- [x] Stable release from v1.0.0. Keep a backup off the host.

## What is not qualified

One persistent conversation per owner with lexical retrieval and optional model summaries. No semantic graph retrieval, multi-thread assistant, provider routing/budgets, editable relationship graph, encrypted raw capture quarantine, full browser-tree reconciliation, automatic sync dashboard, TrueNAS share enumeration, network discovery, source ACL propagation. CLI connectors support only the contracts in their README. Existing upstream imports, archiving, authentication and client workflows are not certification of DenAtlas parity. No notarization or store submission. The phone apps don’t update themselves. No real owner data or infrastructure was accessed for validation. See release notes for actual artifacts and signing status.
