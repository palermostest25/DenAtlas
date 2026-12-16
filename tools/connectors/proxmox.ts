import { once } from "node:events";
import https from "node:https";
import { isIPv4 } from "node:net";
import { id, row, rows, text } from "./sdk.ts";
import {
  DEFAULT_WEB_PORTS,
  isPrivateLanIpv4,
  mapWithConcurrency,
  probeWebUi,
  tcpOpen,
  type WebUiProbeResult,
} from "./probe.ts";

export interface ProxmoxConfig {
  account: string;
  origin: string;
  username?: string;
  token: string;
  allowInsecureLan?: boolean;
}

type Requester = (
  method: "GET" | "POST",
  path: string,
  headers: Record<string, string>,
  body?: string,
) => Promise<{ status: number; json: unknown }>;

function isPrivateIpv4(host: string) {
  return isIPv4(host) && /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host);
}

export function validateProxmox(config: ProxmoxConfig) {
  id(config.account);
  const url = new URL(config.origin);
  if (url.protocol !== "https:" || url.origin !== config.origin || url.username || url.password) {
    throw Error("Expected canonical HTTPS Proxmox origin");
  }
  if (config.allowInsecureLan && !isPrivateIpv4(url.hostname)) {
    throw Error("Self-signed TLS override is limited to private LAN IPv4 addresses");
  }
  if (!config.token.trim()) throw Error("Missing Proxmox credential");
  if (config.username && !/^[\w.-]+@[\w.-]+$/.test(config.username.trim())) {
    throw Error("Expected Proxmox username like root@pam");
  }
  return url.origin;
}

function makeRequester(origin: string, allowInsecureLan: boolean): Requester {
  const base = new URL(origin);
  return (method, path, headers, body) =>
    new Promise((resolve, reject) => {
      const target = new URL(path, base);
      if (target.origin !== base.origin) {
        reject(Error("Origin mismatch"));
        return;
      }
      const req = https.request(
        target,
        {
          method,
          headers: {
            Accept: "application/json",
            ...headers,
            ...(body ? { "Content-Length": String(Buffer.byteLength(body)) } : {}),
          },
          rejectUnauthorized: !allowInsecureLan,
          timeout: 15000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.byteLength;
            if (size > 8 * 1024 * 1024) {
              req.destroy(Error("Response too large"));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            try {
              resolve({ status: res.statusCode ?? 0, json: raw ? JSON.parse(raw) : null });
            } catch {
              resolve({ status: res.statusCode ?? 0, json: null });
            }
          });
        },
      );
      req.on("timeout", () => req.destroy(Error("Proxmox request timeout")));
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
}

function firstPrivateIp(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  for (const iface of value) {
    if (!iface || typeof iface !== "object") continue;
    const rec = iface as Record<string, unknown>;
    const inet = typeof rec.inet === "string" ? rec.inet.split("/")[0] : "";
    if (inet && isPrivateIpv4(inet)) return inet;
    if (Array.isArray(rec["ip-addresses"])) {
      for (const addr of rec["ip-addresses"]) {
        if (addr && typeof addr === "object") {
          const ip = (addr as Record<string, unknown>)["ip-address"];
          if (typeof ip === "string" && isPrivateIpv4(ip)) return ip;
        }
      }
    }
  }
  return null;
}

const KNOWN_PORTS: [RegExp, string][] = [
  [/home[-_ ]?assistant/i, "http://{ip}:8123"],
  [/pi[-_ ]?hole/i, "http://{ip}/admin"],
  [/authentik/i, "http://{ip}:9000"],
  [/forgejo|gitea/i, "http://{ip}:3000"],
  [/litellm/i, "http://{ip}:4000"],
  [/kasm/i, "https://{ip}"],
  [/technitium/i, "http://{ip}:5380"],
  [/traefik/i, "http://{ip}:8080"],
  [/arcane/i, "http://{ip}"],
  [/proxmoxdatacentermanager|pdm/i, "https://{ip}:8443"],
  [/coder/i, "http://{ip}:3000"],
  [/1panel/i, "http://{ip}"],
  [/searxng/i, "http://{ip}"],
];

function guessServiceUrl(name: string, ip: string | null) {
  if (!ip) return null;
  for (const [pattern, template] of KNOWN_PORTS) {
    if (pattern.test(name)) return template.replace("{ip}", ip);
  }
  return null;
}

export async function* syncProxmox(config: ProxmoxConfig, request?: Requester) {
  const origin = validateProxmox(config);
  const source = "proxmox:" + id(config.account);
  const send = request ?? makeRequester(origin, Boolean(config.allowInsecureLan));
  const secrets = [config.token];
  const authHeaders: Record<string, string> = {};

  if (config.username) {
    const form = new URLSearchParams({
      username: config.username.trim(),
      password: config.token,
    }).toString();
    const res = await send(
      "POST",
      "/api2/json/access/ticket",
      { "Content-Type": "application/x-www-form-urlencoded" },
      form,
    );
    if (res.status < 200 || res.status >= 300) throw Error("Proxmox authentication failed");
    const data = row(row(res.json).data);
    const ticket = data.ticket;
    if (typeof ticket !== "string" || !ticket) throw Error("Proxmox authentication failed");
    secrets.push(ticket);
    authHeaders.Cookie = `PVEAuthCookie=${ticket}`;
  } else {
    authHeaders.Authorization = config.token.startsWith("PVEAPIToken=")
      ? config.token
      : `PVEAPIToken=${config.token}`;
  }

  const res = await send("GET", "/api2/json/cluster/resources", authHeaders);
  if (res.status < 200 || res.status >= 300) throw Error(`Proxmox HTTP ${res.status}`);
  const resources = rows(row(res.json).data);

  for (const item of resources) {
    const type = typeof item.type === "string" ? item.type : "";
    if (type === "node") {
      const node = typeof item.node === "string" ? item.node : "pve";
      const status = typeof item.status === "string" ? item.status : "unknown";
      const out = text(
        `Proxmox VE (${node}) ${origin}`,
        "Proxmox Virtual Environment hypervisor dashboard",
        `Node: ${node}`,
        `Status: ${status}`,
      );
      if (secrets.some((s) => out.includes(s))) throw Error("Credential reflected");
      yield { source, externalId: `node:${id(node)}`, text: out };
      continue;
    }

    if (type !== "lxc" && type !== "qemu") continue;
    const vmid = Number(item.vmid);
    if (!Number.isInteger(vmid) || vmid <= 0) continue;
    const node = typeof item.node === "string" ? item.node : "pve";
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : `${type}-${vmid}`;
    const status = typeof item.status === "string" ? item.status : "unknown";
    const tags = typeof item.tags === "string" && item.tags.trim() ? item.tags.trim().replaceAll(";", ", ") : "";
    const memGiB =
      typeof item.maxmem === "number" && item.maxmem > 0
        ? `${Math.round((item.maxmem / 1024 ** 3) * 10) / 10} GiB`
        : "";

    let ip: string | null = null;
    if (status === "running" && type === "lxc") {
      try {
        const netRes = await send(
          "GET",
          `/api2/json/nodes/${encodeURIComponent(node)}/lxc/${vmid}/interfaces`,
          authHeaders,
        );
        if (netRes.status >= 200 && netRes.status < 300 && netRes.json && typeof netRes.json === "object") {
          ip = firstPrivateIp((netRes.json as Record<string, unknown>).data);
        }
      } catch {
        ip = null;
      }
    } else if (status === "running" && type === "qemu") {
      try {
        const netRes = await send(
          "GET",
          `/api2/json/nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/network-get-interfaces`,
          authHeaders,
        );
        if (netRes.status >= 200 && netRes.status < 300 && netRes.json && typeof netRes.json === "object") {
          const data = (netRes.json as Record<string, unknown>).data;
          if (data && typeof data === "object") {
            ip = firstPrivateIp((data as Record<string, unknown>).result);
          }
        }
      } catch {
        ip = null;
      }
    }

    const probedServices: WebUiProbeResult[] = [];
    if (
      process.env.DENATLAS_PROBE_WEBUI === "true" &&
      status === "running" &&
      ip &&
      isPrivateLanIpv4(ip)
    ) {
      const openFlags = await mapWithConcurrency(DEFAULT_WEB_PORTS, 16, (p) =>
        tcpOpen(ip, p, 300),
      );
      const openPorts = DEFAULT_WEB_PORTS.filter((_, i) => openFlags[i]);
      const hits = await mapWithConcurrency(openPorts, 8, (p) =>
        probeWebUi(ip, p, { timeoutMs: 1800 }),
      );
      const seenUrls = new Set<string>();
      for (const hit of hits) {
        if (!hit || seenUrls.has(hit.url)) continue;
        seenUrls.add(hit.url);
        probedServices.push(hit);
      }
    }

    const bestProbe = probedServices[0] ?? null;
    const directUrl = bestProbe?.url ?? guessServiceUrl(name, ip);
    const pveUrl = `${origin}/#v1:0:=${type}/${vmid}`;
    const primaryUrl = directUrl ?? pveUrl;
    const out = text(
      `${name} ${primaryUrl}`,
      bestProbe?.title && `Web UI: ${bestProbe.title}`,
      bestProbe?.description,
      `Proxmox ${type === "lxc" ? "LXC container" : "VM"} ${vmid} on node ${node}`,
      `Status: ${status}`,
      ip && `IP: ${ip}`,
      memGiB && `Memory: ${memGiB}`,
      tags && `Tags: ${tags}`,
      directUrl && `Proxmox ID: ${type}/${vmid} on ${new URL(origin).host}`,
    );
    if (secrets.some((s) => out.includes(s))) throw Error("Credential reflected");
    yield { source, externalId: `${type}:${vmid}`, text: out };

    for (const extra of probedServices.slice(1, 5)) {
      const extraOut = text(
        `${extra.title || name} (${name} :${extra.port}) ${extra.url}`,
        extra.description,
        `Web service on Proxmox ${type === "lxc" ? "LXC" : "VM"} ${name} (${ip})`,
      );
      if (secrets.some((s) => extraOut.includes(s))) throw Error("Credential reflected");
      yield { source, externalId: `${type}:${vmid}:port:${extra.port}`, text: extraOut };
    }
  }
}

async function main() {
  const account = process.argv[2] ?? "primary";
  const config: ProxmoxConfig = {
    account,
    origin: process.env.PROXMOX_ORIGIN ?? "",
    username: process.env.PROXMOX_USERNAME || undefined,
    token: process.env.DENATLAS_PROXMOX_TOKEN ?? "",
    allowInsecureLan: process.env.PROXMOX_ALLOW_HTTP === "true",
  };
  for await (const item of syncProxmox(config)) {
    if (!process.stdout.write(JSON.stringify(item) + "\n")) await once(process.stdout, "drain");
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error("Proxmox sync failed. Check HTTPS origin, credentials, LAN TLS setting and API access.");
    process.exitCode = 1;
  });
}
