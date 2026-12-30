import { z } from "zod";

import { STATUSES } from "@karakeep/db/atlasCount";
import type { CountPlan, Status } from "@karakeep/db/atlasCount";
import { OPINION_FILTERS } from "@karakeep/db/atlasStatements";
import type { OpinionFilter } from "@karakeep/db/atlasStatements";

/** The only things a question can turn into, whoever worked them out. */
export const planSchema = z
  .object({
    unit: z.enum(["projects", "instances"]),
    from: z.enum(["saved", "network"]),
    homelab: z.boolean(),
    borderline: z.boolean(),
    topic: z.array(z.string().trim().min(1).max(60)).max(6),
    statuses: z.array(z.enum(STATUSES)).max(5),
    where: z.enum([
      "",
      "arcane",
      "proxmox",
      "truenas",
      "homeassistant",
      "network",
    ]),
    opinions: z.array(z.enum(OPINION_FILTERS)).max(8),
    starred: z.boolean(),
    todo: z.enum(["", "any", "open"]),
    archived: z.boolean(),
    since: z.union([z.literal(""), z.iso.datetime()]),
    until: z.union([z.literal(""), z.iso.datetime()]),
    like: z.string().max(80),
    group: z.enum(["", "category"]),
  })
  .partial();

export interface Question {
  /** Only what the question itself says. */
  plan: Partial<CountPlan>;
  ask: "count" | "list";
  /** Builds on the answer before it. */
  follows: boolean;
  /** The very same list again, opened up. */
  same: boolean;
  /** The name of what alternatives are wanted to. */
  like?: string;
}

function offset(at: number, timezone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]),
  ) as Record<string, number>;
  return (
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ) -
    Math.floor(at / 1000) * 1000
  );
}

/** When a day starts where the owner lives. Months and days may overflow. */
function midnight(year: number, month: number, day: number, timezone: string) {
  const wall = Date.UTC(year, month, day);
  const guess = wall - offset(wall, timezone);
  return new Date(wall - offset(guess, timezone)).toISOString();
}

const MONTHS =
  "january february march april may june july august september october november december".split(
    " ",
  );

/** The first moment of a period, and the first one after it. */
export function periodOf(words: string, now: number, timezone: string) {
  const local = new Date(now + offset(now, timezone));
  const [y, m, d] = [
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  ];
  const span = (from: number[], to: number[]) => ({
    since: midnight(from[0], from[1], from[2], timezone),
    until: midnight(to[0], to[1], to[2], timezone),
  });
  const monday = d - ((local.getUTCDay() + 6) % 7);
  if (/today/.test(words)) return span([y, m, d], [y, m, d + 1]);
  if (/yesterday/.test(words)) return span([y, m, d - 1], [y, m, d]);
  if (/this week/.test(words)) return span([y, m, monday], [y, m, monday + 7]);
  if (/last week/.test(words)) return span([y, m, monday - 7], [y, m, monday]);
  if (/this month/.test(words)) return span([y, m, 1], [y, m + 1, 1]);
  if (/last month/.test(words)) return span([y, m - 1, 1], [y, m, 1]);
  if (/this year/.test(words)) return span([y, 0, 1], [y + 1, 0, 1]);
  if (/last year/.test(words)) return span([y - 1, 0, 1], [y, 0, 1]);
  const month = MONTHS.findIndex((name) => words.includes(name));
  if (month < 0) return null;
  // "In December" is the last one there was.
  const year = month > m ? y - 1 : y;
  return span([year, month, 1], [year, month + 1, 1]);
}

const NOUN =
  "projects?|tools?|apps?|applications?|services?|things?|stuff|software|programs?|repos(?:itories)?|repositor(?:y|ies)|items?|deployments?";
const NOT =
  "(?:not|n't|never|yet to|still (?:need|have) to|without|nor)(?:\\s+(?:yet|been|actually|even|ever|got(?:ten)? (?:around|round) to|to|have|i))*";
const RATE = {
  love: "lov(?:e|ed)|ador(?:e|ed)|(?:my )?favou?rites?",
  like: "lik(?:e|ed)|enjoy(?:ed)?",
  dislike: "dislik(?:e|ed)|hat(?:e|ed)|(?:do|did)(?:n't| not) like",
};
const FILLER = new Set(
  "a an the of in on at to for and or but with by from as is are was were am be been being do does did done have has had having i i'm i've my me mine we our you there here it its this that these those them they which what what's whats who how many much number count total different distinct separate unique show list give tell see me all any every some anything something else also only just now already currently still yet right so far then please can could would should will might want ones one saved save got get own use using used atlas denatlas library collection related about type kind sort kinds types sorts found keep not say said call called rate rated mark marked think thought why ever actually really best most more altogether exactly around across each host hosts home server servers local up out across".split(
    " ",
  ),
);
// These have an answer already, from a search rather than an inventory.
const OTHER =
  /\b(?:links?|bookmarks?|notes|articles?|videos?|records?|files?|people|tags?|words|characters|emails?)\b/;

/** Reads a question about what is saved, running or liked. */
export function readQuestion(
  raw: string,
  {
    prior,
    now = Date.now(),
    timezone = "UTC",
  }: { prior?: boolean; now?: number; timezone?: string } = {},
): Question | null {
  const text = raw
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/["“”]/g, "")
    .replace(/\b(what|that|which|who|there|it|here)'s\b/g, "$1 is")
    .replace(/[?.!,;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length > 300) return null;
  const count =
    /\bhow many\b|\b(?:number|count|total) of\b|^count\b|\bhow much of\b/.test(
      text,
    );
  const list =
    /^(?:and |so |ok |okay )*(?:which|what|what's|whats|show|list|any|are there|give me|do i have|have i|tell me)\b/.test(
      text,
    );
  const opener =
    /^(?:and |but |ok |okay |now |then |so )*(?:only|just|what about|how about|exclude|excluding|without|ignore|hide|leave out|include|including|group|sort|of (?:those|them|these)|which (?:ones|of|have|are|were|has|is)\b|which$|show (?:me|them|those|the list)|list (?:them|those)|how many (?:of (?:those|them|these)|are|is|have)\b|what are they|what about)/.test(
      text,
    );
  if (!count && !list && !(prior && opener)) return null;
  if (
    /^(?:which ones?|which|show (?:me|them|those|the list|me them|me the list|me those)|list (?:them|those)(?: all)?|what are they|which ones are (?:they|those))$/.test(
      text.replace(/^(?:and|ok|okay|so) /, ""),
    )
  )
    return prior ? { plan: {}, ask: "list", follows: true, same: true } : null;

  let rest = ` ${text} `;
  const take = (words: string | RegExp) => {
    const pattern =
      typeof words === "string" ? new RegExp(`\\b(?:${words})\\b`) : words;
    const found = pattern.exec(rest);
    if (found) rest = rest.replace(pattern, " ");
    return found;
  };
  const plan: Partial<CountPlan> = {};

  const like = take(
    new RegExp(
      `\\b(?:(?:alternatives?|similar|comparable) (?:to|for)|(?:${NOUN}|anything|something) (?:just )?like(?= (?!i\\b)))\\s+(.+?)(?=\\s+(?:(?:do|did|have|that|which|am|are|can) (?:i|have|are)\\b|i\\b|saved\\b)|\\s*$)`,
    ),
  )?.[1];

  const period = take(
    new RegExp(
      `(?:in |during |over )?(?:today|yesterday|(?:this|last) (?:week|month|year)|(?<=in )(?:${MONTHS.join("|")}))`,
    ),
  )?.[0];
  const span = period && periodOf(period, now, timezone);

  const statuses = new Set<Status>();
  const has = (...found: Status[]) => found.forEach((one) => statuses.add(one));
  const deploy =
    "deploy(?:ed|ing|ment)?|install(?:ed|ing)?|set(?:ting)? ?up|host(?:ed|ing)?|spun up|spin up|up and running";
  if (
    take(
      /\b(?:(?:no|without(?: any)?) (?:known |verified |real )?(?:deployment |install(?:ation)? )?(?:evidence|status)|unknown(?: (?:deployment )?status)?|unverified|unconfirmed)\b/,
    )
  )
    has("unknown");
  if (
    take(
      new RegExp(
        `\\b(?:have|has|did|do|had)?(?:\\s+i)?\\s*${NOT}\\s+(?:tr(?:y|ied)|tested|looked at)(?: (?:out|yet))?\\b|\\b(?:could|can|should) i (?:still )?(?:try|deploy|run|host|install)(?: (?:out|next))?\\b|\\b(?:left|still|next) to try\\b`,
      ),
    )
  )
    has("undeployed", "unknown");
  const gone =
    /\b(?:no longer|not? (?:currently|any ?more|right now|at the moment)|used to)\b/.test(
      rest,
    );
  if (
    take(
      new RegExp(
        `${NOT}\\s+(?:currently |right now )?(?:running|up)\\b|\\bnot running\\b`,
      ),
    )
  )
    has("stopped", "removed", "undeployed");
  if (
    take(new RegExp(`${NOT}\\s+(?:currently )?(?:${deploy})\\b`)) ||
    take("undeployed|never deployed")
  )
    has("undeployed", ...(gone ? (["removed"] as const) : []));
  if (
    take(
      new RegExp(
        `\\b(?:used to (?:run|have|be|host)|removed|taken down|uninstalled|no longer (?:${deploy}|running|there))\\b`,
      ),
    )
  )
    has("removed");
  if (take("stopped|switched off|turned off|shut down|exited")) {
    take(deploy);
    has("stopped");
  }
  const mine =
    /\b(?:am i|i'm|i am|do i|are) (?:currently |now )?run(?:ning)?\b/;
  const running = take(mine) ?? take("running|run|live|online");
  if (running) {
    take(deploy);
    if (!statuses.size) has("running");
  }
  const deployed = !statuses.size && !span && take(deploy);
  if (deployed) has("running", "stopped");
  // Only when it was put to use is known. When it was saved isn't the same.
  if (span && !take(deploy)) return null;

  const opinions = new Set<OpinionFilter>();
  if (take("chang(?:e|ed) my mind(?: about| on)?|chang(?:e|ed) my opinion"))
    opinions.add("changed");
  if (
    take(
      "unrated|not rated|(?:have|did)(?:n't| not) (?:i )?rated?|no (?:rating|opinion)",
    )
  )
    opinions.add("none");
  if (take("(?:have|has|with) (?:my )?(?:notes|comments)"))
    opinions.add("noted");
  if (take(RATE.dislike)) opinions.add("dislike");
  if (take("meh|mediocre")) opinions.add("meh");
  if (take("mixed")) opinions.add("mixed");
  if (take(RATE.love)) opinions.add("love");
  // Casually, what someone loves is also something they like.
  if (take(RATE.like)) opinions.add("love").add("like");

  if (
    take(
      /\b(?:on )?(?:my )?(?:open )?(?:todoist|to-?dos?)\s+(?:\w+\s+)?list\b|\bopen (?:to-?dos?|tasks?)\b/,
    )
  )
    plan.todo = "open";
  else if (
    take(
      /\b(?:an? |any )?(?:to-?dos?|tasks?)(?: (?:in|on) (?:my )?todoist)?\b/,
    ) ||
    take(/\b(?:in|on) (?:my )?todoist\b/)
  )
    plan.todo = "any";

  const where = take(
    /\b(?:in|on|from|under|with)?\s*(arcane|docker|proxmox|true ?nas|home ?assistant)\b/,
  )?.[1].replace(/\s/g, "");
  // "Docker monitoring tools" is a topic, and Arcane is what runs it here.
  if (where) plan.where = (where === "docker" ? "arcane" : where) as "arcane";
  if (take(/\bstarred(?: on github)?\b|\bgithub stars?\b|\bstars? on github\b/))
    plan.starred = true;
  if (
    take(
      /\b(?:exclud\w+|without|not|no|ignore|hide|leave out|minus)(?: the| any| my)? archived(?: ones| repos(?:itories)?| projects)?\b/,
    )
  )
    plan.archived = false;
  if (
    take(
      /\b(?:include|including|with|plus)(?: the| any)? (?:borderline|maybe|unsure)\b(?: ones| items| projects)?/,
    )
  )
    plan.borderline = true;
  if (
    take(
      /\b(?:group|grouped|split|sorted?)?\s*(?:it |them )?by (?:category|type|kind)\b/,
    )
  )
    plan.group = "category";
  if (
    take(
      /\bhome[ -]?labs?\b|\b(?:i )?(?:could |can )?self[ -]?host(?:ed|ing|able)?\b/,
    )
  )
    plan.homelab = true;

  if (take(/\b(?:containers?|instances?|vms?|virtual machines?|lxcs?)\b/))
    plan.unit = "instances";
  const other = OTHER.exec(rest)?.[0];
  const noun = take(NOUN);
  while (take(NOUN));
  if (other && !plan.unit) return null;

  const saved =
    /\b(?:saved|atlas|denatlas|library|collection|bookmarked)\b/.test(rest);
  const everywhere =
    /\b(?:across|on|in) (?:all |every |my |each )*(?:hosts?|servers?|network|home)\b/.test(
      rest,
    );
  take(/\bnetwork(?= )(?<=(?:my|the) network)/);

  const wanted = [...statuses];
  if (wanted.length) plan.statuses = wanted;
  if (opinions.size) plan.opinions = [...opinions];
  if (span) Object.assign(plan, span);

  // Whatever is left says what it's about, a word or two at most.
  const topic = rest
    .split(/\b(?:and|or)\b/)
    .map((part) =>
      part
        .split(/[^\p{L}\p{N}+#-]+/u)
        .filter(
          (word) => word && !FILLER.has(word) && word !== "n't" && word !== "t",
        )
        .join(" "),
    )
    .filter(Boolean);
  if (topic.length > 3 || topic.some((part) => part.split(" ").length > 3))
    return null;
  if (topic.length) plan.topic = topic;

  // "What's on Proxmox" is for a search, which can tell about all of it.
  const known = Object.keys(plan).some(
    (key) => key !== "topic" && (count || !["where", "unit"].includes(key)),
  );
  const pointsBack =
    /\b(?:them|those|these|that|ones)\b/.test(text) &&
    !/\bones (?:that )?i\b/.test(text) &&
    !/\bthat (?:i|are|is|have|has|could|were)\b/.test(text);
  const follows = !!prior && !saved && !like && (opener || pointsBack || !noun);
  if (!known && !like && !(count && noun) && !(follows && topic.length))
    return null;
  // "What's the service I'm running for 2FA" wants one answer, not a list.
  if (
    !count &&
    !follows &&
    !like &&
    /^(?:which|what|what's|whats|show me|tell me)(?: is| was| are| were)? (?:the|that|a|an|my) \S/.test(
      text,
    ) &&
    !/\b(?:stuff|things|tools|apps|projects|services|ones|games|repos)\b/.test(
      text,
    )
  )
    return null;

  if (!follows) {
    const running = wanted.every((one) =>
      ["running", "stopped", "removed"].includes(one),
    );
    // What runs at home needn't have been saved first.
    if (
      !saved &&
      !opinions.size &&
      !plan.starred &&
      !like &&
      running &&
      (span ||
        plan.unit === "instances" ||
        everywhere ||
        mine.test(` ${text} `) ||
        (wanted.length && !plan.homelab))
    )
      plan.from = "network";
    // A desktop app or an article was never going to be deployed.
    if (
      !opinions.size &&
      !like &&
      wanted.some((one) => one === "undeployed" || one === "unknown")
    )
      plan.homelab = true;
  }
  return { plan, ask: count ? "count" : "list", follows, same: false, like };
}

const OPINION_ASIDE = new RegExp(
  `\\b(?:that |which )?(?:i |did i |i'd )(?:really |actually |absolutely |quite |said (?:i )?(?:was )?|have )*(?:(${RATE.dislike}|found bad)|(meh|thought was meh)|(${RATE.love}|found (?:great|amazing))|(${RATE.like}|prefer(?:red)?|found good))(?: (?:the )?(?:most|best|so much|a lot))?\\b|\\bmy (favou?rite)\\b`,
);

/**
 * "What was that transcription app I loved?" is a search with one extra clue.
 * Returns the search without the clue.
 */
export function readRecall(raw: string) {
  const text = raw.toLowerCase().replace(/[‘’]/g, "'");
  const found = OPINION_ASIDE.exec(text);
  if (!found) return null;
  const [all, dislike, meh, love, like, favourite] = found;
  const opinions: OpinionFilter[] = dislike
    ? ["dislike"]
    : meh
      ? ["meh"]
      : love || favourite
        ? ["love"]
        : like
          ? ["love", "like"]
          : [];
  if (/most|best|prefer/.test(all)) opinions.push("like", "noted");
  const rest = text
    .replace(all, " ")
    .replace(/[?.!,]/g, " ")
    .replace(
      /\b(?:what|which|who|where|when|was|is|were|are|the|that|one|called|name|of|did|do|app|apps|tool|tools|thing|program|software|site|website|again|for|me|my|find|show)\b|'s\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  return { q: rest, opinions: [...new Set(opinions)] };
}
