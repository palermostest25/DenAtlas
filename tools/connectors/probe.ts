import { connect } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export interface WebUiProbeResult {
  url: string;
  finalUrl: string;
  scheme: "http" | "https";
  host: string;
  port: number;
  status: number;
  title: string;
  description: string;
  server: string;
}

export const DEFAULT_WEB_PORTS = [
  80, 443, 3000, 3001, 4000, 5000, 5380, 7080, 8000, 8006, 8080, 8081, 8090,
  8096, 8123, 8443, 8888, 9000, 9090, 9443, 10000,
];

export const NON_WEB_PORTS = new Set([
  21, 22, 23, 25, 53, 110, 111, 123, 135, 137, 138, 139, 143, 161, 389, 445,
  465, 514, 587, 636, 993, 995, 1433, 1521, 2049, 3306, 3389, 5432, 5672, 5900,
  6379, 6881, 9092, 11211, 27017, 30026, 51820,
]);

const MAX_BYTES = 32768;
const MAX_REDIRECTS = 3;

export function isPrivateLanIpv4(host: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host.trim());
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code >= 32 && code < 127 ? String.fromCharCode(code) : " ";
    })
    .replace(/\s+/g, " ")
    .trim();
}

export function extractHtmlMetadata(html: string): {
  title: string;
  description: string;
} {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const ogTitle =
    /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(
      html,
    ) ??
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:title["'][^>]*>/i.exec(
      html,
    );
  const appName =
    /<meta\b[^>]*name=["']application-name["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(
      html,
    ) ??
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']application-name["'][^>]*>/i.exec(
      html,
    );
  const descMatch =
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(
      html,
    ) ??
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']description["'][^>]*>/i.exec(
      html,
    ) ??
    /<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(
      html,
    );

  const rawTitle =
    (titleMatch?.[1] ?? "").trim() ||
    (ogTitle?.[1] ?? "").trim() ||
    (appName?.[1] ?? "").trim();
  const title = decodeHtmlEntities(rawTitle).slice(0, 120);
  const description = decodeHtmlEntities(descMatch?.[1] ?? "").slice(0, 240);
  return { title, description };
}

function formatUrl(scheme: "http" | "https", host: string, port: number) {
  const defaultPort =
    (scheme === "http" && port === 80) || (scheme === "https" && port === 443);
  return defaultPort ? `${scheme}://${host}` : `${scheme}://${host}:${port}`;
}

export function tcpOpen(
  host: string,
  port: number,
  timeoutMs = 350,
): Promise<boolean> {
  if (!isPrivateLanIpv4(host) || port < 1 || port > 65535)
    return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

interface RawFetchResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function readOnlyGet(
  urlStr: string,
  timeoutMs: number,
): Promise<RawFetchResult | null> {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return Promise.resolve(null);
  }
  if (!isPrivateLanIpv4(u.hostname)) return Promise.resolve(null);
  if (u.protocol !== "http:" && u.protocol !== "https:")
    return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: RawFetchResult | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const fn = u.protocol === "https:" ? httpsRequest : httpRequest;
    const req = fn(
      u,
      {
        method: "GET",
        timeout: timeoutMs,
        headers: {
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
          "User-Agent": "DenAtlas-Discovery/1.0 (read-only)",
          Connection: "close",
        },
        ...(u.protocol === "https:" ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          const remaining = MAX_BYTES - total;
          if (remaining > 0) {
            chunks.push(
              chunk.length > remaining ? chunk.subarray(0, remaining) : chunk,
            );
            total += Math.min(chunk.length, remaining);
          }
          if (total >= MAX_BYTES) {
            res.destroy();
            finish({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          }
        });
        res.on("end", () =>
          finish({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", () => finish(null));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish(null);
    });
    req.on("error", () => finish(null));
    req.end();
  });
}

function headerStr(
  headers: Record<string, string | string[] | undefined>,
  key: string,
): string {
  const v = headers[key.toLowerCase()];
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

function extractRealm(wwwAuth: string): string {
  const m = /realm="([^"]+)"/i.exec(wwwAuth);
  return m?.[1]?.trim() ?? "";
}

async function probeScheme(
  scheme: "http" | "https",
  host: string,
  port: number,
  timeoutMs: number,
): Promise<{ result: WebUiProbeResult | null; needsHttps?: boolean }> {
  let currentUrl = formatUrl(scheme, host, port);
  let last: RawFetchResult | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    last = await readOnlyGet(currentUrl, timeoutMs);
    if (!last || !last.status) return { result: null };

    // Detect plain HTTP sent to an HTTPS port (nginx / Go / Caddy / Proxmox / etc.)
    if (
      scheme === "http" &&
      (last.status === 400 || last.status === 497) &&
      /https|ssl|tls/i.test(last.body)
    ) {
      return { result: null, needsHttps: true };
    }

    if (
      last.status >= 300 &&
      last.status < 400 &&
      headerStr(last.headers, "location")
    ) {
      try {
        const next = new URL(headerStr(last.headers, "location"), currentUrl);
        // Stay strictly on the same private LAN host
        if (
          next.hostname !== host ||
          (next.protocol !== "http:" && next.protocol !== "https:")
        ) {
          break;
        }
        currentUrl = next.href;
        continue;
      } catch {
        break;
      }
    }
    break;
  }

  if (!last || !last.status) return { result: null };
  // Skip bare 502/503/504 proxy errors with no HTML title, or 404 plain API-only endpoints with no title
  const contentType = headerStr(last.headers, "content-type").toLowerCase();
  const isHtml =
    contentType.includes("text/html") ||
    contentType.includes("application/xhtml") ||
    /<!doctype html|<html\b|<title\b/i.test(last.body.slice(0, 1024));
  const { title: htmlTitle, description } = isHtml
    ? extractHtmlMetadata(last.body)
    : { title: "", description: "" };
  const realm = extractRealm(headerStr(last.headers, "www-authenticate"));
  const server = headerStr(last.headers, "server").slice(0, 80);

  const title = htmlTitle || realm;
  // Require either HTML response, a meaningful title/realm, or an auth challenge on a web status
  if (!isHtml && !title && last.status !== 401 && last.status !== 200) {
    return { result: null };
  }
  if (!isHtml && !title && contentType && !contentType.includes("json")) {
    return { result: null };
  }

  const finalParsed = new URL(currentUrl);
  const finalScheme = finalParsed.protocol === "https:" ? "https" : "http";
  const finalPort = finalParsed.port
    ? Number(finalParsed.port)
    : finalScheme === "https"
      ? 443
      : 80;

  return {
    result: {
      url: formatUrl(finalScheme, host, finalPort),
      finalUrl: currentUrl,
      scheme: finalScheme,
      host,
      port: finalPort,
      status: last.status,
      title,
      description,
      server,
    },
  };
}

export async function probeWebUi(
  host: string,
  port: number,
  options?: { preferHttps?: boolean; timeoutMs?: number },
): Promise<WebUiProbeResult | null> {
  if (!isPrivateLanIpv4(host) || port < 1 || port > 65535) return null;
  if (NON_WEB_PORTS.has(port)) return null;
  const timeoutMs = options?.timeoutMs ?? 2000;
  const preferHttps =
    options?.preferHttps ??
    (port === 443 || port === 8443 || port === 9443 || port === 8006);

  const firstScheme: "http" | "https" = preferHttps ? "https" : "http";
  const first = await probeScheme(firstScheme, host, port, timeoutMs);
  if (first.result) return first.result;

  const fallbackScheme: "http" | "https" =
    firstScheme === "https" ? "http" : "https";
  if (first.needsHttps || preferHttps) {
    const second = await probeScheme(fallbackScheme, host, port, timeoutMs);
    if (second.result) return second.result;
  } else {
    // Some custom ports speak HTTPS without returning an HTTP 400 body (they drop the plain socket)
    const second = await probeScheme("https", host, port, timeoutMs);
    if (second.result) return second.result;
  }
  return null;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let index = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, concurrency), items.length) },
    async () => {
      while (index < items.length) {
        const current = index++;
        results[current] = await worker(items[current]);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

export function parsePortList(raw?: string): number[] {
  if (!raw || !raw.trim()) return [...DEFAULT_WEB_PORTS];
  const out = new Set<number>();
  for (const part of raw.split(/[\s,;]+/)) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 65535 && !NON_WEB_PORTS.has(n)) {
      out.add(n);
    }
  }
  return out.size ? [...out].slice(0, 64) : [...DEFAULT_WEB_PORTS];
}

export function probeEnabled(): boolean {
  return process.env.DENATLAS_PROBE_WEBUI !== "false";
}
