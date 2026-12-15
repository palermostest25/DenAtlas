import { gitlab, gitea, linkwarden, raindrop, paperless, homeassistant } from "./inventory.ts";
import { github, todoist, arcane, json } from "./adapters.ts";
import { run } from "./sdk.ts";

try {
  const [, , provider, account] = process.argv;
  const registry = new Map([github, todoist, arcane, gitlab, gitea, linkwarden, raindrop, paperless, homeassistant].map((module) => [module.id, module]));
  const module = provider === "json" ? json(process.env.JSON_PATH ?? "/items.json") : registry.get(provider);
  if (!module) throw Error("Unknown connector");
  const prefix = module.id.toUpperCase();
  await run(module, { account, origin: module.origin ?? process.env[`${prefix}_ORIGIN`],
    username: module === arcane ? process.env.ARCANE_USERNAME : undefined,
    token: module.auth === "none" ? undefined : process.env[`DENATLAS_${prefix}_TOKEN`] });
} catch {
  console.error("Connector failed; check account, configuration, permissions and provider availability.");
  process.exitCode = 1;
}
