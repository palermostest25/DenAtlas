import { once } from "node:events";
import {
  DEFAULT_WEB_PORTS,
  isPrivateLanIpv4,
  mapWithConcurrency,
  parsePortList,
  probeWebUi,
  tcpOpen,
} from "./probe.ts";
import type { WebUiProbeResult } from "./probe.ts";
import { id } from "./sdk.ts";

const MAX_HOSTS = 1024;

function ipToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  return (
    (((parts[0] << 24) >>> 0) +
      ((parts[1] << 16) >>> 0) +
      ((parts[2] << 8) >>> 0) +
      (parts[3] >>> 0)) >>>
    0
  );
}

function intToIp(n: number): string {
  return [
    (n >>> 24) & 255,
    (n >>> 16) & 255,
    (n >>> 8) & 255,
    n & 255,
  ].join(".");
}

export function expandLanTargets(spec: string): string[] {
  const tokens = spec
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.length) throw Error("Enter at least one private LAN subnet or IP");
  const hosts = new Set<string>();
  for (const token of tokens) {
    const slash = token.indexOf("/");
    if (slash === -1) {
      if (!isPrivateLanIpv4(token))
        throw Error("Only private LAN IPv4 addresses are allowed");
      hosts.add(token);
      if (hosts.size > MAX_HOSTS) throw Error("Too many hosts (max 1024)");
      continue;
    }
    const baseIp = token.slice(0, slash);
    const prefix = Number(token.slice(slash + 1));
    if (
      !isPrivateLanIpv4(baseIp) ||
      !Number.isInteger(prefix) ||
      prefix < 22 ||
      prefix > 32
    ) {
      throw Error("Invalid private LAN CIDR (use /22 to /32)");
    }
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    const network = (ipToInt(baseIp) & mask) >>> 0;
    const count = 2 ** (32 - prefix);
    const start = prefix <= 30 ? 1 : 0;
    const end = prefix <= 30 ? count - 1 : count;
    for (let i = start; i < end; i++) {
      const ip = intToIp((network + i) >>> 0);
      if (!isPrivateLanIpv4(ip)) continue;
      hosts.add(ip);
      if (hosts.size > MAX_HOSTS) throw Error("Too many hosts (max 1024)");
    }
  }
  return [...hosts];
}

export async function* discoverNetwork(
  account: string,
  subnetSpec: string,
  portSpec?: string,
  deps?: {
    tcp?: (host: string, port: number) => Promise<boolean>;
    probe?: (host: string, port: number) => Promise<WebUiProbeResult | null>;
  },
) {
  const source = "network:" + id(account);
  const hosts = expandLanTargets(subnetSpec);
  const ports = parsePortList(portSpec);
  const checkTcp = deps?.tcp ?? ((h, p) => tcpOpen(h, p, 300));
  const checkWeb = deps?.probe ?? ((h, p) => probeWebUi(h, p, { timeoutMs: 2200 }));

  const pairs: { host: string; port: number }[] = [];
  for (const host of hosts) {
    for (const port of ports) {
      pairs.push({ host, port });
    }
  }

  const openFlags = await mapWithConcurrency(pairs, 64, (pair) =>
    checkTcp(pair.host, pair.port),
  );
  const openPairs = pairs.filter((_, i) => openFlags[i]);

  const probed = await mapWithConcurrency(openPairs, 16, (pair) =>
    checkWeb(pair.host, pair.port),
  );

  // Deduplicate by final canonical origin+port (e.g. :80 redirecting to :443 on same host)
  const seen = new Set<string>();
  for (const hit of probed) {
    if (!hit) continue;
    const key = `${hit.host}:${hit.port}:${hit.scheme}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const label = hit.title || `LAN web service on ${hit.host}:${hit.port}`;
    const lines = [
      `${label} — discovered LAN service on ${hit.host}:${hit.port}`,
      hit.description,
      hit.server ? `Server: ${hit.server}` : "",
      hit.url,
    ].filter(Boolean);

    yield {
      source,
      externalId: `lan:${hit.host}:${hit.port}`,
      text: lines.join("\n"),
    };
  }
}

async function main() {
  const subnet = process.env.NETWORK_SUBNETS ?? process.env.NETWORK_ORIGIN ?? "";
  const ports =
    process.env.NETWORK_PORTS ??
    process.env.JSON_PATH ??
    DEFAULT_WEB_PORTS.join(",");
  for await (const item of discoverNetwork(
    process.argv[2] ?? "primary",
    subnet,
    ports,
  )) {
    if (!process.stdout.write(JSON.stringify(item) + "\n"))
      await once(process.stdout, "drain");
  }
}

if (import.meta.main)
  main().catch((err) => {
    console.error(
      err instanceof Error ? err.message : "Network discovery failed.",
    );
    process.exitCode = 1;
  });
