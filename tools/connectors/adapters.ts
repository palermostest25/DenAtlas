import { id, row, rows, text, type Connector, type Host, type RepoInfo, type Row } from "./sdk.ts";
import { isPrivateLanIpv4, mapWithConcurrency, probeWebUi, type WebUiProbeResult } from "./probe.ts";

function list(value: unknown) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string").join(", ") : "";
}

function repoText(repo: Row, own: boolean) {
  if (typeof repo.full_name !== "string" || !/^[\w-]+\/[\w.-]+$/.test(repo.full_name)) throw Error("Invalid repository");
  return text(
    `${repo.full_name} https://github.com/${repo.full_name}`,
    repo.description,
    list(repo.topics),
    repo.language,
    repo.license && row(repo.license).spdx_id,
    repo.archived && "Archived",
    // Only the month, and only for the owner's repositories: busy starred ones
    // would otherwise change on every sync.
    own && typeof repo.pushed_at === "string" && `Last push: ${repo.pushed_at.slice(0, 7)}`,
  );
}

function repoInfo(repo: Row): RepoInfo {
  const say = (value: unknown, max = 400) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
  const license = repo.license ? say(row(repo.license).spdx_id, 40) : undefined;
  return {
    name: String(repo.full_name),
    description: say(repo.description),
    homepage: say(repo.homepage),
    topics: Array.isArray(repo.topics) ? repo.topics.filter((topic) => typeof topic === "string").slice(0, 20) : undefined,
    license: license === "NOASSERTION" ? undefined : license,
    language: say(repo.language, 40),
    archived: repo.archived === true || undefined,
    fork: repo.fork === true || undefined,
  };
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
          yield { externalId: `${resource}:${id(repo.id)}`, text: repoText(repo, resource === "repos"), repo: repoInfo(repo) };
        }
        if (batch.length < 100) break;
      }
    }
  },
};

export function githubUser(username: string, authenticated = false): Connector {
  const clean = username.trim();
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(clean)) throw Error("Invalid GitHub username");
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    id: "github",
    name: "GitHub",
    sdk: 1,
    version: "1.1.0",
    resources: ["starred", "repos"],
    origin: "https://api.github.com",
    auth: authenticated ? "bearer" : "none",
    routes: [new RegExp(`^/users/${escaped}/(starred|repos)$`)],
    async *sync(host) {
      for (const resource of this.resources) {
        for (let page = 1; ; page++) {
          const query: Record<string, string> = { page: String(page), per_page: "100" };
          if (resource === "repos") query.type = "owner";
          const batch = rows(await host.get(`/users/${clean}/${resource}`, query));
          for (const repo of batch) {
            if (repo.private === true || repo.visibility === "internal") continue;
            yield { externalId: `${resource}:${id(repo.id)}`, text: repoText(repo, resource === "repos"), repo: repoInfo(repo) };
          }
          if (batch.length < 100) break;
        }
      }
    },
  };
}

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

const NON_WEB_PORTS = new Set([22, 25, 53, 67, 123, 465, 587, 3306, 5432, 6379, 6557, 19132, 27017, 33060, 51820]);
const PREFERRED_WEB_PRIVATE = [443, 8443, 80, 8080, 3000, 8000, 5000, 3552, 3456, 3001, 8081, 8090, 9000];

function safeOriginUrl(raw: unknown) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function serviceUrlFor(container: Row, agentOrigin: string | null) {
  if (!agentOrigin) return null;
  let host: string;
  try {
    host = new URL(agentOrigin).hostname;
  } catch {
    return null;
  }
  const tcpPorts = rows(container.ports ?? []).filter((p) => {
    const pub = p.publicPort;
    const priv = p.privatePort;
    return (
      typeof pub === "number" &&
      Number.isInteger(pub) &&
      pub > 0 &&
      pub <= 65535 &&
      (p.type === undefined || p.type === "tcp") &&
      !NON_WEB_PORTS.has(pub) &&
      !(typeof priv === "number" && NON_WEB_PORTS.has(priv))
    );
  });
  if (!tcpPorts.length) return null;
  tcpPorts.sort((a, b) => {
    const ia = PREFERRED_WEB_PRIVATE.indexOf(Number(a.privatePort));
    const ib = PREFERRED_WEB_PRIVATE.indexOf(Number(b.privatePort));
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    return ra - rb || Number(a.publicPort) - Number(b.publicPort);
  });
  const chosen = tcpPorts[0];
  const pub = Number(chosen.publicPort);
  const priv = Number(chosen.privatePort);
  const https = priv === 443 || priv === 8443 || pub === 443 || pub === 8443;
  const scheme = https ? "https" : "http";
  const defaultPort = https ? 443 : 80;
  return `${scheme}://${host}${pub === defaultPort ? "" : ":" + pub}`;
}

function safeLabel(value: unknown, max = 280) {
  if (typeof value !== "string") return "";
  const cleaned = value.trim().replace(/\s+/g, " ").slice(0, max);
  if (/(?:password|api[_-]?key|token|secret|signature)\s*[:=]|\bBearer\s+/i.test(cleaned)) return "";
  return cleaned;
}

function candidateContainerPorts(container: Row): number[] {
  const ports = rows(container.ports ?? []);
  const tcpPorts = ports.filter((p) => {
    const pub = Number(p.publicPort);
    const priv = Number(p.privatePort);
    const type = typeof p.type === "string" ? p.type.toLowerCase() : "tcp";
    return (
      type === "tcp" &&
      Number.isInteger(pub) &&
      pub > 0 &&
      pub <= 65535 &&
      !NON_WEB_PORTS.has(pub) &&
      (!Number.isInteger(priv) || !NON_WEB_PORTS.has(priv))
    );
  });
  tcpPorts.sort((a, b) => {
    const ia = PREFERRED_WEB_PRIVATE.indexOf(Number(a.privatePort));
    const ib = PREFERRED_WEB_PRIVATE.indexOf(Number(b.privatePort));
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    return ra - rb || Number(a.publicPort) - Number(b.publicPort);
  });
  return [...new Set(tcpPorts.map((p) => Number(p.publicPort)))];
}

function containerName(container: Row) {
  const [name] = Array.isArray(container.names) ? container.names : [];
  return typeof name === "string" && /^\/?([\w.-]{1,200})$/.exec(name)?.[1];
}

function containerText(
  container: Row,
  agentOrigin: string | null,
  probed?: WebUiProbeResult | null,
) {
  const labels = row(container.labels ?? {});
  const ports = rows(container.ports ?? [])
    .map(({ publicPort, privatePort }) => [publicPort, privatePort].filter((n) => Number.isInteger(n) && Number(n) > 0).join(":"))
    .filter(Boolean);
  // Docker lists ports in a different order every time.
  const uniquePorts = [...new Set(ports)].sort((a, b) => parseInt(a) - parseInt(b) || (a < b ? -1 : 1));
  const image = typeof container.image === "string" && /^[\w./:-]+(?:@sha256:[a-f0-9]{64})?$/.test(container.image) && container.image;
  const source = labels["org.opencontainers.image.source"];
  const safeSource = typeof source === "string" && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(source) ? source : "";
  const serviceUrl = probed?.url ?? serviceUrlFor(container, agentOrigin);
  const ociTitle = safeLabel(labels["org.opencontainers.image.title"], 120);
  const ociDesc = safeLabel(labels["org.opencontainers.image.description"], 280);
  const webTitle = safeLabel(probed?.title, 120);
  const webDesc = safeLabel(probed?.description, 240);
  const names = list(container.names);
  const project = safeLabel(labels["com.docker.compose.project"], 80);
  const service = safeLabel(labels["com.docker.compose.service"], 80);
  const headline = [ociTitle || webTitle || project || names, serviceUrl].filter(Boolean).join(" ");
  return text(
    headline || names,
    ociDesc || webDesc,
    webTitle && webTitle !== ociTitle && `Web UI: ${webTitle}`,
    image && `Image: ${image}`,
    container.state && `State: ${String(container.state)}`,
    uniquePorts.length && `Ports: ${uniquePorts.join(", ")}`,
    project && `Project: ${project}`,
    service && `Service: ${service}`,
    serviceUrl ? (safeSource && `Repo: ${safeSource.replace("https://github.com/", "")}`) : safeSource,
  );
}

export const arcane: Connector = {
  id: "arcane", name: "Arcane", sdk: 1, version: "1.2.0", resources: ["agents", "projects", "containers"],
  origin: null, auth: "api-key", routes: [/^\/api\/app\/version$/, /^\/api\/agents(?:\/[\w-]+\/(projects|containers))?$/],
  async *sync(host) {
    const version = row(await host.get("/api/app/version")).currentVersion;
    const doProbe = process.env.DENATLAS_PROBE_WEBUI === "true";
    for await (const agent of pages(host, "/api/agents")) {
      const key = id(agent.id);
      const agentUrl = safeOriginUrl(agent.apiUrl);
      const agentHost = agentUrl ? new URL(agentUrl).hostname : "";
      yield {
        externalId: `agent:${key}`,
        text: text(
          [agent.name, agentUrl].filter(Boolean).join(" "),
          agentUrl && "Docker container management dashboard (Arcane)",
          version,
          agent.status,
          agent.connected === false && "Disconnected",
        ),
      };
      if (agent.connected === false) continue;
      for await (const entry of pages(host, `/api/agents/${key}/projects`)) {
        const detail = text(entry.name, entry.status, entry.gitOpsSyncMode);
        yield { externalId: `projects:${key}:${id(entry.id)}`, text: text(detail, `Arcane host: ${String(agent.name ?? "")}`) };
      }
      const containers: Row[] = [];
      for await (const entry of pages(host, `/api/agents/${key}/containers`)) {
        containers.push(entry);
      }
      const probes =
        doProbe && isPrivateLanIpv4(agentHost)
          ? await mapWithConcurrency(containers, 16, async (c) => {
              if (String(c.state ?? "").toLowerCase() !== "running") return null;
              for (const port of candidateContainerPorts(c).slice(0, 4)) {
                const hit = await probeWebUi(agentHost, port, { timeoutMs: 1500 });
                if (hit) return hit;
              }
              return null;
            })
          : containers.map(() => null);
      for (let i = 0; i < containers.length; i++) {
        const detail = containerText(containers[i], agentUrl, probes[i]);
        // Updating a container gives it a new ID, while its name stays.
        const name = containerName(containers[i]);
        const was = `containers:${key}:${id(containers[i].id)}`;
        yield { externalId: name ? `containers:${key}:${name}` : was, was, text: text(detail, `Arcane host: ${String(agent.name ?? "")}`) };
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
