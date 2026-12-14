import { id, row, rows, text, type Connector, type Host, type Row } from "./sdk.ts";

function list(value: unknown) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string").join(", ") : "";
}

export const github: Connector = {
  id: "github", name: "GitHub", sdk: 1, version: "1.0.0", resources: ["starred", "repos"],
  origin: "https://api.github.com", auth: "bearer", routes: [/^\/user\/(starred|repos)$/],
  async *sync(host) {
    for (const resource of this.resources) {
      for (let page = 1; ; page++) {
        const query: Record<string, string> = { page: String(page), per_page: "100" };
        if (resource === "repos") query.type = "owner";
        const batch = rows(await host.get(`/user/${resource}`, query));
        for (const repo of batch) {
          if (repo.private !== false || repo.visibility === "internal") continue;
          if (typeof repo.full_name !== "string" || !/^[\w-]+\/[\w.-]+$/.test(repo.full_name)) throw Error("Invalid repository");
          yield { externalId: `${resource}:${id(repo.id)}`, text: text(`https://github.com/${repo.full_name}`,
            repo.description, list(repo.topics), repo.language, repo.license && row(repo.license).spdx_id,
            repo.archived && "Archived", repo.pushed_at) };
        }
        if (batch.length < 100) break;
      }
    }
  },
};

export const todoist: Connector = {
  id: "todoist", name: "Todoist", sdk: 1, version: "1.0.0", resources: ["tasks"],
  origin: "https://api.todoist.com", auth: "bearer", routes: [/^\/api\/v1\/tasks$/],
  async *sync(host) {
    const query = new URLSearchParams({ limit: "100" });
    const seen = new Set<string>();
    while (true) {
      const page = row(await host.get("/api/v1/tasks", Object.fromEntries(query)));
      for (const task of rows(page.results)) {
        const key = id(task.id);
        yield { externalId: key, text: text(`https://app.todoist.com/app/task/${key}`, task.content,
          task.description, list(task.labels), task.project_id && `Project: ${id(task.project_id)}`,
          task.section_id && `Section: ${id(task.section_id)}`, Number.isInteger(task.priority) && `Priority: ${task.priority}`,
          task.due && text("Due:", row(task.due).date, row(task.due).timezone, row(task.due).string),
          task.deadline && text("Deadline:", row(task.deadline).date)) };
      }
      const cursor = page.next_cursor;
      if (cursor == null) break;
      if (typeof cursor !== "string" || !cursor || seen.has(cursor)) throw Error("Invalid cursor");
      seen.add(cursor);
      query.set("cursor", cursor);
    }
  },
};

async function* pages(host: Host, path: string) {
  let start = 0;
  while (true) {
    const page = row(await host.get(path, { start: String(start), limit: "50" }));
    const batch = rows(page.data);
    yield* batch;
    const next = row(page.pagination).hasNextPage;
    if (next === false) break;
    if (next !== true || !batch.length) throw Error("Invalid pagination");
    start += batch.length;
  }
}

function containerText(container: Row) {
  const labels = row(container.labels ?? {});
  const ports = rows(container.ports ?? []).map(({ publicPort, privatePort }) =>
    [publicPort, privatePort].filter(Number.isInteger).join(":"));
  const image = typeof container.image === "string" && /^[\w./:-]+(?:@sha256:[a-f0-9]{64})?$/.test(container.image) && container.image;
  const source = labels["org.opencontainers.image.source"];
  return text(list(container.names), image, container.state, ports.join(", "),
    labels["com.docker.compose.project"], labels["com.docker.compose.service"],
    typeof source === "string" && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(source) && source);
}

export const arcane: Connector = {
  id: "arcane", name: "Arcane", sdk: 1, version: "1.0.0", resources: ["agents", "projects", "containers"],
  origin: null, auth: "api-key", routes: [/^\/api\/app\/version$/, /^\/api\/agents(?:\/[\w-]+\/(projects|containers))?$/],
  async *sync(host) {
    const version = row(await host.get("/api/app/version")).currentVersion;
    for await (const agent of pages(host, "/api/agents")) {
      const key = id(agent.id);
      yield { externalId: `agent:${key}`, text: text(agent.name, version, agent.status, agent.connected === false && "Disconnected") };
      if (agent.connected === false) continue;
      for (const kind of ["projects", "containers"]) {
        for await (const entry of pages(host, `/api/agents/${key}/${kind}`)) {
          const detail = kind === "projects" ? text(entry.name, entry.status, entry.gitOpsSyncMode) : containerText(entry);
          yield { externalId: `${kind}:${key}:${id(entry.id)}`, text: text(agent.name, detail) };
        }
      }
    }
  },
};

export function json(path: string, fields = { id: "id", title: "title", description: "description", url: "url" }): Connector {
  if (!/^\/[\w-]+(?:\/[\w-]+)*(?:\.json)?$/.test(path)) throw Error("Invalid feed path");
  return {
    id: "json", name: "JSON", sdk: 1, version: "1.0.0", resources: ["items"], origin: null, auth: "none",
    routes: [new RegExp(`^${path.replaceAll(".", "\\.")}$`)],
    async *sync(host) {
      for (const item of rows(await host.get(path))) {
        const url = item[fields.url];
        yield { externalId: id(item[fields.id]), text: text(typeof url === "string" && /^https?:\/\//.test(url) && url,
          item[fields.title], item[fields.description]) };
      }
    },
  };
}
