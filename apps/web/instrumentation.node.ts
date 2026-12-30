import { db } from "@karakeep/db";
import {
  initEventLogger,
  initTracing,
  loadAllPlugins,
} from "@karakeep/shared-server";

import { bootstrapAutoSync } from "./server/atlasSync";
import { bootstrapTodoistImport } from "./server/atlasTodoistImport";

await loadAllPlugins();
await initTracing("web");
await initEventLogger("web");
bootstrapAutoSync(db.$client);
bootstrapTodoistImport(db);
