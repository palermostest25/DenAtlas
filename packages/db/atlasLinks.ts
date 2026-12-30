/** Drops what Markdown or a sentence left at the end of a link. */
export function trimLink(raw: string) {
  let url = raw;
  while (url) {
    const last = url[url.length - 1];
    const open = { ")": "(", "]": "[", "}": "{" }[last];
    const stray = open
      ? url.split(last).length > url.split(open).length
      : /[.,;!*>'"`]/.test(last);
    if (!stray) break;
    url = url.slice(0, -1);
  }
  return url;
}

const TRACKING =
  /^(utm_[a-z_]+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|twclid|ttclid|yclid|igshid|igsh|mc_cid|mc_eid|_hsenc|_hsmi|vero_id|ref_src|ref_url)=/i;
// These sites use "ref" for a branch, not for where a visitor came from.
const CODE_HOSTS = /(^|\.)(github|gitlab|bitbucket|codeberg)\.(com|org)$/;
const SHARE_HOSTS = /(^|\.)(youtube\.com|youtu\.be|spotify\.com)$/;
const SEARCH_HOSTS =
  /(^|\.)(google(\.[a-z]{2,3}){1,2}|bing\.com|duckduckgo\.com|search\.brave\.com|ecosia\.org|startpage\.com|kagi\.com|search\.yahoo\.com|yandex\.com|baidu\.com)$/;
const REDIRECTS: [RegExp, string, string[]][] = [
  [/(^|\.)google(\.[a-z]{2,3}){1,2}$/, "/url", ["q", "url"]],
  [/^l\.(facebook|instagram)\.com$/, "/l.php", ["u"]],
  [/(^|\.)youtube\.com$/, "/redirect", ["q"]],
  [/^out\.reddit\.com$/, "", ["url"]],
];

/** The address to save: whole, without tracking or stray Markdown. */
export function cleanUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(trimLink(raw.trim()));
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) return null;
  for (const [host, path, names] of REDIRECTS)
    if (host.test(url.hostname) && (!path || url.pathname === path)) {
      const target = names.map((name) => url.searchParams.get(name));
      const inner = target.find((value) => /^https?:\/\//i.test(value ?? ""));
      if (inner) return cleanUrl(inner);
    }
  // Taken apart by hand, since URLSearchParams would rewrite what stays.
  url.search = url.search
    .slice(1)
    .split("&")
    .filter(
      (part) =>
        !TRACKING.test(part) &&
        !(/^ref=/i.test(part) && !CODE_HOSTS.test(url.hostname)) &&
        !(part.startsWith("si=") && SHARE_HOSTS.test(url.hostname)),
    )
    .join("&");
  if (/^#(:~:|google_vignette$)/.test(url.hash)) url.hash = "";
  return url.href;
}

export function privateHost(host: string) {
  return (
    !host.includes(".") ||
    /\.(local|lan|internal|home|home\.arpa|localhost|ts\.net)$/.test(host) ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.)/.test(
      host,
    ) ||
    host.startsWith("[")
  );
}

/** Whether an address only says what was looked for. */
export function isSearch(url: URL) {
  return (
    SEARCH_HOSTS.test(url.hostname) &&
    (/^\/(search|webhp)/.test(url.pathname) || url.searchParams.has("q"))
  );
}

/**
 * What stays the same however a link to a page was written. The path, what's
 * asked for and the part of the page are all kept, since they can matter.
 */
export function linkKey(raw: string) {
  const clean = cleanUrl(raw);
  if (!clean) return null;
  const url = new URL(clean);
  const host = url.host.replace(/^www\./, "");
  return `${host}${url.pathname.replace(/\/+$/, "")}${url.search}${url.hash}`;
}

// Pages on github.com that look like a repository but aren't.
const NOT_OWNERS = new Set(
  "about apps codespaces collections contact customer-stories enterprise events explore features issues login marketplace notifications orgs organizations pricing pulls readme search security sessions settings signup site solutions sponsors stars team topics trending users".split(
    " ",
  ),
);

export interface RepoLink {
  /** "owner/name" in lowercase, as GitHub ignores case. */
  repo: string;
  /** What follows the repository, or nothing for the repository itself. */
  path: string;
}

/** The GitHub repository an address leads to or into, if any. */
export function repoLink(raw: string): RepoLink | null {
  const clean = cleanUrl(/^https?:/i.test(raw) ? raw : `https://${raw}`);
  if (!clean) return null;
  const url = new URL(clean);
  if (url.hostname.replace(/^www\./, "") !== "github.com") return null;
  const [user = "", name = "", ...rest] = url.pathname
    .split("/")
    .filter(Boolean);
  const repo = name.replace(/\.git$/i, "");
  if (
    !/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(user) ||
    !/^[\w.-]+$/.test(repo) ||
    NOT_OWNERS.has(user.toLowerCase())
  )
    return null;
  return { repo: `${user}/${repo}`.toLowerCase(), path: rest.join("/") };
}
