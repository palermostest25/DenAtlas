import { id, row, rows, text, type Connector } from "./sdk.ts";

function link(value: unknown) {
  if (typeof value !== "string" || !/^https?:\/\/[^\s]+$/i.test(value) || !URL.canParse(value)) return;
  const url = new URL(value);
  if (!url.username && !url.password) return value;
}

export const gitlab: Connector = {
  id: "gitlab", name: "GitLab", sdk: 1, version: "1.0.0", resources: ["projects"],
  origin: null, auth: "bearer", routes: [/^\/api\/v4\/projects$/],
  async *sync(host) {
    for (let page = 1; ; page++) {
      const batch = rows(await host.get("/api/v4/projects", {
        membership: "true", visibility: "public", order_by: "id", per_page: "100", page: String(page),
      }));
      for (const project of batch) {
        if (project.visibility !== "public") continue;
        yield { externalId: id(project.id), text: text(link(project.web_url), project.path_with_namespace, project.description) };
      }
      if (batch.length < 100) break;
    }
  },
};

export const gitea: Connector = {
  id: "gitea", name: "Gitea", sdk: 1, version: "1.0.0", resources: ["repos"],
  origin: null, auth: "token", routes: [/^\/api\/v1\/user\/repos$/],
  async *sync(host) {
    let previous: string | undefined;
    for (let page = 1; ; page++) {
      const batch = rows(await host.get("/api/v1/user/repos", { page: String(page), limit: "50" }));
      // The instance can cap limit below 50.
      if (!batch.length) break;
      const first = id(batch[0].id);
      if (first === previous) throw Error("Repeated page");
      previous = first;
      for (const repo of batch) {
        if (repo.private !== false || repo.internal !== false) continue;
        yield { externalId: id(repo.id), text: text(link(repo.html_url), repo.full_name, repo.description) };
      }
    }
  },
};

export const linkwarden: Connector = {
  id: "linkwarden", name: "Linkwarden", sdk: 1, version: "1.0.0", resources: ["links"],
  origin: null, auth: "bearer", routes: [/^\/api\/v1\/links$/],
  async *sync(host) {
    let cursor: number | undefined;
    while (true) {
      const page = row(await host.get("/api/v1/links", cursor ? { cursor: String(cursor) } : undefined));
      const batch = rows(page.response);
      if (!batch.length) break;
      // Default order is descending ID, including records without a URL.
      for (const entry of batch) {
        const key = entry.id;
        if (typeof key !== "number" || !Number.isSafeInteger(key) || key <= 0 ||
            (cursor !== undefined && key >= cursor)) throw Error("Invalid cursor");
        cursor = key;
        const url = link(entry.url);
        if (url) yield { externalId: id(key), text: text(url, entry.name) };
      }
    }
  },
};

export const raindrop: Connector = {
  id: "raindrop", name: "Raindrop.io", sdk: 1, version: "1.0.0", resources: ["raindrops"],
  origin: "https://api.raindrop.io", auth: "bearer", routes: [/^\/rest\/v1\/raindrops\/0$/],
  async *sync(host) {
    for (let page = 0; ; page++) {
      const result = row(await host.get("/rest/v1/raindrops/0", { page: String(page), perpage: "50" }));
      if (result.result !== true) throw Error("Invalid bookmark response");
      const batch = rows(result.items);
      for (const entry of batch) {
        const url = link(entry.link);
        if (url) yield { externalId: id(entry._id), text: text(url, entry.title) };
      }
      if (batch.length < 50) break;
    }
  },
};

export const paperless: Connector = {
  id: "paperless", name: "Paperless-ngx", sdk: 1, version: "1.0.0", resources: ["documents"],
  origin: null, auth: "Token", routes: [/^\/api\/documents\/$/],
  async *sync(host) {
    for (let page = 1; ; page++) {
      const result = row(await host.get("/api/documents/", { fields: "id,title", page: String(page) }));
      const batch = rows(result.results);
      for (const doc of batch) {
        const key = id(doc.id);
        yield { externalId: key, text: text(doc.title) || `Document ${key}` };
      }
      if (result.next === null) break;
      if (typeof result.next !== "string" || !result.next || !batch.length) throw Error("Invalid pagination");
    }
  },
};

// Sensors and the like number in the thousands and aren't worth finding again.
const HOME_ASSISTANT_GROUPS = new Map([
  ["automation", "automations"], ["script", "scripts"], ["scene", "scenes"], ["light", "lights"],
  ["switch", "switches"], ["climate", "heating and cooling"], ["cover", "blinds and doors"], ["lock", "locks"],
  ["camera", "cameras"], ["media_player", "TVs and speakers"], ["fan", "fans"], ["vacuum", "vacuums"],
  ["alarm_control_panel", "alarms"],
]);

export const homeassistant: Connector = {
  id: "homeassistant", name: "Home Assistant", sdk: 1, version: "2.0.0", resources: ["entities"],
  origin: null, auth: "bearer", routes: [/^\/api\/states$/],
  async *sync(host) {
    const groups = new Map<string, Set<string>>();
    for (const entity of rows(await host.get("/api/states"))) {
      const key = entity.entity_id;
      if (typeof key !== "string" || !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(key)) throw Error("Invalid entity ID");
      const domain = key.split(".")[0];
      if (!HOME_ASSISTANT_GROUPS.has(domain)) continue;
      const name = row(entity.attributes).friendly_name;
      const names = groups.get(domain) ?? new Set();
      groups.set(domain, names.add(typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : key));
    }
    for (const [domain, names] of groups)
      yield { externalId: domain, text: text(`Home Assistant ${HOME_ASSISTANT_GROUPS.get(domain)}`,
        ...[...names].sort().slice(0, 250).map((name) => `- ${name}`)) };
  },
};
