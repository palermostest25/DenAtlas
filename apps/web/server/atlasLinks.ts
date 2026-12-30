import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";

import { cleanUrl, isSearch, privateHost } from "@karakeep/db/atlasLinks";

export { cleanUrl };

export interface FoundLink {
  url: string;
  /** The words the link was put on, if they say anything about it. */
  text: string;
}

/**
 * What a link is good for. "search" only says what was looked for, "private"
 * may open something for whoever has it, and "aside" is where the task came
 * from rather than what it's about.
 */
export type LinkUse = "save" | "search" | "private" | "aside";

const SECRET_PARAMS =
  /[?&#](access_token|id_token|refresh_token|token|api_?key|key|password|passwd|pwd|secret|signature|sig|x-(amz|goog)-(signature|credential)|jwt|session(id)?|otp|invite_token|reset_token)=/i;
const SECRET_PATHS =
  /\/(oauth2?|authorize|sso|magic-?link|reset-password|password-reset|verify-email)(\/|$)/i;
const ASIDES =
  /^(app\.todoist\.com|todoist\.com|mail\.google\.com|outlook\.(live|office)\.com|mail\.proton\.me|files\.todoist\.com)$/;
const GENERIC_TEXT =
  /^((original |saved |open |the |this |my )*(safari |chrome |browser |google |web ?)?(tab|link|page|site|website|url|search|source|home|homepage|repo|repository|here|article|video|post|docs|message|email)( link| page| search)?|open saved link|original gmail message|read( more| the full newsletter)?|click here|download)$/i;

/** Whether words such as "here" or "Safari tab" say nothing about a link. */
export function isGeneric(text: string) {
  return GENERIC_TEXT.test(text);
}

export function linkUse(address: string): LinkUse {
  const url = new URL(address);
  if (ASIDES.test(url.hostname)) return "aside";
  if (
    url.username ||
    url.password ||
    privateHost(url.hostname) ||
    SECRET_PARAMS.test(url.search + url.hash) ||
    (url.searchParams.has("code") && url.searchParams.has("state")) ||
    SECRET_PATHS.test(url.pathname)
  )
    return "private";
  if (isSearch(url)) return "search";
  return "save";
}

/** Every link in some Markdown, each once, in the order they appear. */
export function findLinks(markdown: string): FoundLink[] {
  const found = new Map<string, FoundLink>();
  const words = (node: Nodes): string =>
    "value" in node
      ? node.value
      : "children" in node
        ? node.children.map(words).join("")
        : "";
  const visit = (node: Nodes) => {
    if (node.type === "link") {
      const url = cleanUrl(node.url);
      if (url) {
        const text = words(node).replace(/\s+/g, " ").trim();
        const says =
          text && !/^(https?:\/\/|www\.)/i.test(text) && !isGeneric(text)
            ? text
            : "";
        const known = found.get(url);
        if (!known) found.set(url, { url, text: says });
        else if (!known.text) known.text = says;
      }
    } else if ("children" in node) node.children.forEach(visit);
  };
  visit(
    fromMarkdown(markdown, {
      extensions: [gfmAutolinkLiteral()],
      mdastExtensions: [gfmAutolinkLiteralFromMarkdown()],
    }),
  );
  return [...found.values()];
}

/** Markdown as someone would read it, with links as just their words. */
export function plainText(markdown: string) {
  return markdown
    .replace(/!?\[([^\]]+)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s+([·•|–—-]\s*)?$/gm, "")
    .trim();
}
