import { createHash } from "node:crypto";
import { once } from "node:events";
import { id, row, rows } from "./sdk.ts";
import { isPrivateLanIpv4, mapWithConcurrency, probeWebUi } from "./probe.ts";
import type { WebUiProbeResult } from "./probe.ts";

type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

const NON_WEB_PORTS = new Set([
  22, 25, 53, 111, 139, 389, 445, 587, 636, 993, 995, 1433, 2049, 3306, 3389,
  5432, 5900, 6379, 6881, 9092, 11211, 27017, 30026, 51820,
]);

const GENERIC_TITLES = new Set(["custom app", "ix app", "custom-app", "ix-app"]);
const GENERIC_DESC =
  /^(this is a custom app where user can use|an application for deploying simple containers)/i;
const SIDECAR_RE =
  /(^|\/)(container-utils|postgres|mariadb|mysql|redis|valkey|memcached|gluetun|watchtower|autoheal)(:|@|$)/i;

// Standard internal container ports used to match sub-services behind a shared VPN/proxy container (e.g. gluetun).
const KNOWN_CONTAINER_PORTS: Record<number, RegExp> = {
  8989: /sonarr/i,
  7878: /radarr/i,
  8686: /lidarr/i,
  9696: /prowlarr/i,
  8191: /flaresolverr/i,
  7474: /autobrr/i,
  6767: /bazarr/i,
  5055: /overseerr|jellyseerr|seerr/i,
  6900: /qbittorrent/i,
  8080: /qbittorrent|sabnzbd/i,
  8096: /jellyfin/i,
  32400: /plex/i,
  4533: /navidrome/i,
  13378: /audiobookshelf/i,
  5000: /cleanuperr|cleanuparr/i,
  11011: /cleanuperr|cleanuparr/i,
};

function privateAddress(url: URL) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(url.hostname);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function validDatasets(datasets: unknown): string[] {
  if (
    !Array.isArray(datasets) ||
    datasets.length > 100 ||
    datasets.some(
      (d) =>
        typeof d !== "string" ||
        !d ||
        d.length > 255 ||
        !d
          .split("/")
          .every((s: string) => /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(s)),
    )
  ) {
    throw Error("Invalid approved scope");
  }
  return [...new Set<string>(datasets)];
}

export function scope(origin: string, datasets: unknown) {
  if (
    !origin.startsWith("https://") ||
    new URL(origin).origin !== origin ||
    !Array.isArray(datasets) ||
    !datasets.length
  ) {
    throw Error("Invalid approved scope");
  }
  return {
    endpoint: "wss" + origin.slice(5) + "/api/current",
    datasets: validDatasets(datasets),
  };
}

export function serviceScope(
  origin: string,
  datasets: unknown = [],
  allowLanHttp = false,
) {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw Error("Invalid approved scope");
  }
  const lan = allowLanHttp && privateAddress(url);
  const protoOk =
    url.protocol === "https:" || (url.protocol === "http:" && lan);
  if (
    !protoOk ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw Error("Invalid approved scope");
  }
  const wsProto = url.protocol === "https:" ? "wss" : "ws";
  const endpoint = `${wsProto}://${url.host}/api/current`;
  const parsedDatasets =
    Array.isArray(datasets) && datasets.length > 0
      ? validDatasets(datasets)
      : [];
  return {
    endpoint,
    origin: url.origin,
    host: url.hostname,
    datasets: parsedDatasets,
    allowSelfSigned: lan && url.protocol === "https:",
  };
}

function rewritePortal(raw: string, host: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (
      u.hostname === "0.0.0.0" ||
      u.hostname === "::" ||
      u.hostname === "[::]" ||
      u.hostname === "127.0.0.1" ||
      u.hostname === "localhost"
    ) {
      u.hostname = host;
    }
    return u.href;
  } catch {
    return null;
  }
}

function pickPortal(portals: unknown, host: string): string | null {
  if (!portals || typeof portals !== "object") return null;
  const entries = Object.entries(portals as Record<string, unknown>).filter(
    ([, v]) => typeof v === "string" && v.trim(),
  ) as [string, string][];
  if (!entries.length) return null;
  entries.sort(([a], [b]) => {
    const aWeb = /web|ui|http|dashboard/i.test(a) ? 0 : 1;
    const bWeb = /web|ui|http|dashboard/i.test(b) ? 0 : 1;
    return aWeb - bWeb;
  });
  for (const [, raw] of entries) {
    const resolved = rewritePortal(raw.trim(), host);
    if (resolved) return resolved;
  }
  return null;
}

interface PortEntry {
  containerPort: number;
  hostPort: number;
  protocol: string;
}

function extractPorts(usedPorts: unknown): PortEntry[] {
  if (!Array.isArray(usedPorts)) return [];
  const out: PortEntry[] = [];
  const seen = new Set<string>();
  for (const entry of usedPorts) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const protocol = String(e.protocol ?? "tcp").toLowerCase();
    const containerPort = Number(e.container_port ?? 0);
    const hostPorts = Array.isArray(e.host_ports) ? e.host_ports : [];
    for (const hp of hostPorts) {
      if (!hp || typeof hp !== "object") continue;
      const hostPort = Number((hp as Record<string, unknown>).host_port ?? 0);
      if (!hostPort || hostPort < 1 || hostPort > 65535) continue;
      const key = `${protocol}:${containerPort}:${hostPort}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ containerPort, hostPort, protocol });
    }
  }
  return out;
}

function pickWebPort(ports: PortEntry[]): number | null {
  const tcp = ports.filter(
    (p) => p.protocol === "tcp" && !NON_WEB_PORTS.has(p.hostPort),
  );
  if (!tcp.length) return null;
  const preferred = tcp.find((p) =>
    [80, 443, 3000, 8000, 8080, 8443, 8888, 9000].includes(p.containerPort),
  );
  return (preferred ?? tcp[0]).hostPort;
}

function formatBytes(bytes: unknown): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)} TB`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${Math.round(n / 1e6)} MB`;
}

function cleanImage(raw: string): string {
  return raw.split("@")[0];
}

function checkNoLeak(text: string, token: string) {
  if (token.length >= 6 && text.includes(token)) {
    throw Error("Credential reflected in TrueNAS response");
  }
}

async function authenticate(call: Rpc, token: string, username?: string) {
  if (!token.trim() || (username && !username.trim()))
    throw Error("Missing credential");
  const authenticated = username
    ? row(
        await call("auth.login_ex", [
          {
            mechanism: "PASSWORD_PLAIN",
            username,
            password: token,
            login_options: { user_info: false },
          },
        ]),
      ).response_type === "SUCCESS"
    : (await call("auth.login_with_api_key", [token])) === true;
  if (!authenticated) throw Error("Authentication failed");
}

export async function* inventory(
  account: string,
  token: string,
  approved: string[],
  call: Rpc,
  username?: string,
) {
  const source = "truenas:" + id(account);
  await authenticate(call, token, username);
  for (const dataset of approved) {
    const result = rows(
      await call("pool.dataset.query", [
        [["id", "=", dataset]],
        {
          select: ["id", "type", "mountpoint"],
          extra: { flat: true, retrieve_children: false },
        },
      ]),
    );
    const entry = result[0];
    if (
      result.length !== 1 ||
      entry.id !== dataset ||
      entry.type !== "FILESYSTEM" ||
      entry.mountpoint !== "/mnt/" + dataset ||
      dataset.includes(token)
    )
      throw Error("Dataset unavailable or unexpected");
    yield {
      source,
      externalId: "dataset:" + createHash("sha256").update(dataset).digest("hex"),
      text: "TrueNAS filesystem " + dataset + "\n" + entry.mountpoint,
    };
  }
}

export async function* discover(
  account: string,
  origin: string,
  token: string,
  call: Rpc,
  username?: string,
  approvedDatasets: string[] = [],
) {
  const source = "truenas:" + id(account);
  const host = new URL(origin).hostname;
  await authenticate(call, token, username);

  // 1. TrueNAS Web UI dashboard itself
  let version = "";
  try {
    const v = await call("system.version", []);
    if (typeof v === "string" && v.trim()) version = v.trim();
  } catch {
    // Non-fatal if system.version is unavailable
  }
  const dashText = [
    `TrueNAS${version ? ` (${version})` : ""} — NAS storage, apps and shares dashboard`,
    `Host: ${host}`,
    origin,
  ].join("\n");
  checkNoLeak(dashText, token);
  yield {
    source,
    externalId: "dashboard:" + host,
    text: dashText,
  };

  // 2. TrueNAS SCALE Apps (Docker apps & custom stacks)
  let appList: Record<string, unknown>[] = [];
  try {
    appList = rows(
      await call("app.query", [
        [],
        {
          select: [
            "name",
            "state",
            "human_version",
            "custom_app",
            "metadata",
            "portals",
            "active_workloads",
          ],
        },
      ]),
    );
  } catch {
    appList = [];
  }

  const doProbe =
    process.env.DENATLAS_PROBE_WEBUI === "true" && isPrivateLanIpv4(host);
  const probedPorts = new Map<number, WebUiProbeResult>();
  if (doProbe && appList.length) {
    const runningPorts = new Set<number>();
    for (const app of appList) {
      if (String(app.state ?? "").toUpperCase() !== "RUNNING") continue;
      const workloads =
        app.active_workloads && typeof app.active_workloads === "object"
          ? (app.active_workloads as Record<string, unknown>)
          : {};
      for (const p of extractPorts(workloads.used_ports)) {
        if (p.protocol === "tcp" && !NON_WEB_PORTS.has(p.hostPort)) {
          runningPorts.add(p.hostPort);
        }
      }
    }
    const portsArr = [...runningPorts];
    const hits = await mapWithConcurrency(portsArr, 16, (port) =>
      probeWebUi(host, port, { timeoutMs: 1600 }),
    );
    for (let i = 0; i < portsArr.length; i++) {
      if (hits[i]) probedPorts.set(portsArr[i], hits[i]!);
    }
  }

  for (const app of appList) {
    const name = String(app.name ?? "").trim();
    if (!name) continue;
    const state = String(app.state ?? "UNKNOWN").toLowerCase();
    const meta =
      app.metadata && typeof app.metadata === "object"
        ? (app.metadata as Record<string, unknown>)
        : {};
    const rawTitle = String(meta.title ?? "").trim();
    const title =
      rawTitle && !GENERIC_TITLES.has(rawTitle.toLowerCase()) ? rawTitle : name;
    const rawDesc = String(meta.description ?? "").trim();
    const desc =
      rawDesc && !GENERIC_DESC.test(rawDesc) ? rawDesc.slice(0, 280) : "";

    const workloads =
      app.active_workloads && typeof app.active_workloads === "object"
        ? (app.active_workloads as Record<string, unknown>)
        : {};
    const allPorts = extractPorts(workloads.used_ports);
    const images = (Array.isArray(workloads.images) ? workloads.images : [])
      .filter((x): x is string => typeof x === "string" && !SIDECAR_RE.test(x))
      .map(cleanImage)
      .slice(0, 4);
    const containers = Array.isArray(workloads.container_details)
      ? (workloads.container_details as Record<string, unknown>[])
      : [];

    const portalUrl = pickPortal(app.portals, host);
    const webPort = pickWebPort(allPorts);
    const appProbe =
      (webPort ? probedPorts.get(webPort) : undefined) ??
      allPorts
        .map((p) => probedPorts.get(p.hostPort))
        .find((x): x is WebUiProbeResult => Boolean(x));
    const appUrl =
      portalUrl ?? appProbe?.url ?? (webPort ? `http://${host}:${webPort}` : null);

    // Emit sub-services for multi-container stacks without a single unified Web UI portal (e.g. arr behind gluetun)
    const appContainers = containers.filter((c) => {
      const img = String(c.image ?? "");
      const svc = String(c.service_name ?? "");
      return svc && !SIDECAR_RE.test(img) && !SIDECAR_RE.test(svc);
    });
    const emittedSubServices: string[] = [];
    const claimedPorts = new Set<number>();
    if (!portalUrl && appContainers.length > 1) {
      for (const c of appContainers) {
        const svcName = String(c.service_name ?? "").trim();
        if (!svcName) continue;
        const cState = String(c.state ?? state).toLowerCase();
        const cImg = cleanImage(String(c.image ?? ""));
        const ownPorts = extractPorts(c.port_config);
        let svcPort = pickWebPort(ownPorts);
        if (!svcPort) {
          // Match by probed Web UI title first, then by known container port
          const titleMatch = allPorts.find((p) => {
            const hit = probedPorts.get(p.hostPort);
            return (
              hit &&
              hit.title.toLowerCase().includes(svcName.toLowerCase())
            );
          });
          if (titleMatch) svcPort = titleMatch.hostPort;
        }
        if (!svcPort) {
          const matched = allPorts.find((p) => {
            const re = KNOWN_CONTAINER_PORTS[p.containerPort];
            return re && (re.test(svcName) || re.test(cImg));
          });
          if (matched) svcPort = matched.hostPort;
        }
        const hit = svcPort ? probedPorts.get(svcPort) : undefined;
        if (svcPort) claimedPorts.add(svcPort);
        const svcUrl = hit?.url ?? (svcPort ? `http://${host}:${svcPort}` : null);
        emittedSubServices.push(
          svcPort ? `${hit?.title || svcName} (:${svcPort})` : svcName,
        );
        const lines = [
          `${hit?.title || svcName} (TrueNAS app ${name}) — ${cState} service on ${host}`,
          hit?.description ?? "",
          cImg ? `Image: ${cImg}` : "",
          svcUrl ?? "",
        ].filter(Boolean);
        const text = lines.join("\n");
        checkNoLeak(text, token);
        yield {
          source,
          externalId: `app:${name}:service:${svcName}`,
          text,
        };
      }
      // Also emit any remaining probed Web UI ports on this stack that weren't matched by name
      for (const p of allPorts) {
        if (claimedPorts.has(p.hostPort)) continue;
        const hit = probedPorts.get(p.hostPort);
        if (!hit) continue;
        claimedPorts.add(p.hostPort);
        const label = hit.title || `${name} :${p.hostPort}`;
        emittedSubServices.push(`${label} (:${p.hostPort})`);
        const text = [
          `${label} (TrueNAS app ${name}) — web service on ${host}:${p.hostPort}`,
          hit.description,
          hit.url,
        ]
          .filter(Boolean)
          .join("\n");
        checkNoLeak(text, token);
        yield {
          source,
          externalId: `app:${name}:port:${p.hostPort}`,
          text,
        };
      }
    }

    const portSummary = [...new Set(allPorts.map((p) => p.hostPort))]
      .sort((a, b) => a - b)
      .slice(0, 12)
      .join(", ");
    const lines = [
      `${title}${title.toLowerCase() !== name.toLowerCase() ? ` (${name})` : ""} — TrueNAS app (${state}) on ${host}`,
      desc || appProbe?.description || "",
      appProbe?.title && appProbe.title.toLowerCase() !== title.toLowerCase()
        ? `Web UI: ${appProbe.title}`
        : "",
      images.length ? `Image: ${images.join(", ")}` : "",
      emittedSubServices.length
        ? `Services: ${emittedSubServices.join(", ")}`
        : "",
      portSummary ? `Ports: ${portSummary}` : "",
      appUrl ?? "",
    ].filter(Boolean);
    const text = lines.join("\n");
    checkNoLeak(text, token);
    yield {
      source,
      externalId: "app:" + name,
      text,
    };
  }

  // 3. Storage pools
  try {
    const pools = rows(await call("pool.query", []));
    for (const p of pools) {
      const name = String(p.name ?? "").trim();
      if (!name) continue;
      const status = String(p.status ?? "").toLowerCase();
      const path = String(p.path ?? `/mnt/${name}`);
      const size = formatBytes(p.size);
      // Two digits, so ordinary use of the pool isn't a change on every sync.
      const free = formatBytes(Number(Number(p.free).toPrecision(2)));
      const text = [
        `TrueNAS pool ${name} (${status || "online"}) on ${host}`,
        `Mount: ${path}${size ? ` · Size: ${size}` : ""}${free ? ` · Free: ${free}` : ""}`,
      ].join("\n");
      checkNoLeak(text, token);
      yield { source, externalId: "pool:" + name, text };
    }
  } catch {
    // Optional if API key lacks pool.query scope
  }

  // 4. Enabled SMB & NFS shares
  try {
    const smbs = rows(await call("sharing.smb.query", []));
    for (const s of smbs) {
      if (s.enabled === false) continue;
      const name = String(s.name ?? "").trim();
      if (!name) continue;
      const path = String(s.path ?? "");
      const comment = String(s.comment ?? "").trim();
      const text = [
        `TrueNAS SMB share ${name} on ${host}`,
        `Address: smb://${host}/${name}${path ? ` · Path: ${path}` : ""}`,
        comment,
      ]
        .filter(Boolean)
        .join("\n");
      checkNoLeak(text, token);
      yield { source, externalId: "smb:" + name, text };
    }
  } catch {
    // Optional
  }

  try {
    const nfss = rows(await call("sharing.nfs.query", []));
    for (const n of nfss) {
      if (n.enabled === false) continue;
      const path = String(n.path ?? "").trim();
      if (!path) continue;
      const comment = String(n.comment ?? "").trim();
      const text = [
        `TrueNAS NFS export ${path} on ${host}`,
        `Address: ${host}:${path}`,
        comment,
      ]
        .filter(Boolean)
        .join("\n");
      checkNoLeak(text, token);
      yield {
        source,
        externalId: "nfs:" + createHash("sha256").update(path).digest("hex"),
        text,
      };
    }
  } catch {
    // Optional
  }

  // 5. Running system services (SMB/CIFS, NFS, SSH, iSCSI, etc.)
  try {
    const svcs = rows(await call("service.query", []));
    const active = svcs
      .filter((s) => s.state === "RUNNING" || s.enable === true)
      .map((s) => `${String(s.service)} (${String(s.state ?? "").toLowerCase()})`);
    if (active.length) {
      const text = `TrueNAS system services on ${host}\nActive: ${active.join(", ")}`;
      checkNoLeak(text, token);
      yield { source, externalId: "services:" + host, text };
    }
  } catch {
    // Optional
  }

  // 6. Optional explicitly approved datasets
  for (const dataset of approvedDatasets) {
    const result = rows(
      await call("pool.dataset.query", [
        [["id", "=", dataset]],
        {
          select: ["id", "type", "mountpoint"],
          extra: { flat: true, retrieve_children: false },
        },
      ]),
    );
    const entry = result[0];
    if (
      result.length !== 1 ||
      entry.id !== dataset ||
      entry.type !== "FILESYSTEM" ||
      entry.mountpoint !== "/mnt/" + dataset ||
      dataset.includes(token)
    )
      throw Error("Dataset unavailable or unexpected");
    yield {
      source,
      externalId: "dataset:" + createHash("sha256").update(dataset).digest("hex"),
      text: "TrueNAS filesystem " + dataset + "\n" + entry.mountpoint,
    };
  }
}

async function main() {
  const allowLan = process.env.TRUENAS_ALLOW_HTTP === "true";
  const rawDatasets = JSON.parse(process.env.TRUENAS_DATASETS ?? "[]");
  const filteredDatasets = Array.isArray(rawDatasets)
    ? rawDatasets.filter((d) => typeof d === "string" && d.trim())
    : [];
  const cfg = serviceScope(
    process.env.TRUENAS_ORIGIN ?? "",
    filteredDatasets,
    allowLan,
  );
  if (cfg.allowSelfSigned) {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  }
  const socket = new WebSocket(cfg.endpoint);
  let sequence = 0;
  const receive = async (event: string) => {
    const signal = AbortSignal.timeout(25000);
    return new Promise<MessageEvent>((resolve, reject) => {
      const controller = new AbortController();
      const done = () => {
        controller.abort();
        reject(Error("Connection failed"));
      };
      const options = { signal: controller.signal };
      signal.addEventListener("abort", done, options);
      socket.addEventListener("close", done, options);
      socket.addEventListener("error", done, options);
      socket.addEventListener(
        event,
        (message) => {
          controller.abort();
          resolve(message as MessageEvent);
        },
        options,
      );
    });
  };
  try {
    await receive("open");
    const call: Rpc = async (method, params) => {
      const id = String(++sequence);
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      const { data } = await receive("message");
      if (typeof data !== "string" || data.length > 16 * 1024 * 1024)
        throw Error("Invalid message");
      const reply = row(JSON.parse(data));
      if (reply.jsonrpc !== "2.0" || reply.id !== id || reply.error)
        throw Error("RPC failed");
      return reply.result;
    };
    for await (const item of discover(
      process.argv[2],
      cfg.origin,
      process.env.DENATLAS_TRUENAS_TOKEN ?? "",
      call,
      process.env.TRUENAS_USERNAME,
      cfg.datasets,
    )) {
      if (!process.stdout.write(JSON.stringify(item) + "\n"))
        await once(process.stdout, "drain");
    }
  } finally {
    socket.close();
  }
}

if (import.meta.main)
  main().catch(() => {
    console.error(
      "TrueNAS discovery failed. Check address, LAN TLS option, API version and read access.",
    );
    process.exitCode = 1;
  });
