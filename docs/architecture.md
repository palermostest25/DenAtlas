# DenAtlas architecture

Based on karakeep-app/karakeep 78d02844d7157bec7182569a6af02ee1984c4cf8 (AGPL-3.0). Preserve LICENSE, notices and corresponding source for every network deployment. Review upstream changes against this baseline; merge deliberately after running migrations on restored data, never automatically into production.

`apps/web` serves Next.js and Hono (`packages/api`); `packages/trpc` owns upstream business logic. `packages/db` holds Drizzle/SQLite and migrations. `apps/workers` runs background tasks with `packages/plugins`, `shared`, `shared-server` and `shared-react` providing infrastructure and client conventions. `apps/mobile`, `browser-extension`, `cli`, `mcp` and `landing` remain separate targets. `packages/sdk`, `open-api`, `benchmarks` and `e2e_tests` support distribution and qualification.

Atlas adds private observations to the same SQLite file, not a second bookmark database. Original bookmarks stay authoritative and are read directly. Captures have no crawler, model or task-write side effects. A receipt groups immutable evidence, proposed tasks and its derived local search entries. Undo removes only that receipt's evidence. User IDs come from upstream authentication, never request bodies.

The application does not control the host. Backups and upgrades belong outside the application trust boundary. Keep active SQLite on local storage and protect recovery material independently.
