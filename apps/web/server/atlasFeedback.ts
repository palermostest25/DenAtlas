import type { Reaction } from "@karakeep/db/atlasStatements";

/** What an opinion is about, as the owner put it. */
export type Subject =
  | { by: "pointer" }
  | { by: "place"; place: number }
  | {
      by: "name";
      name: string;
      /** Could just as well be a search, so it has to match something saved. */
      loose: boolean;
      /** "The subscription" may be a part of whatever is open. */
      article: boolean;
    };

export interface OpinionPart {
  /** Left out when it says nothing about how good it is. */
  value?: Reaction | null;
  scope?: string;
  versus?: string;
}
export interface Feedback {
  about: Subject;
  parts: OpinionPart[];
}

const WORDS: Record<Reaction, string> = {
  love: "loved|love|amazing|incredible|awesome|fantastic|excellent|brilliant|perfect|superb|outstanding|phenomenal|insane|unreal|wonderful|magic|stellar|great|genius|goated|top[- ]notch|game[- ]?changer|game[- ]changing|life[- ]?changing|the best|best|favou?rite|❤️?|😍|🔥",
  like: "liked|like|good|nice|solid|useful|handy|cool|neat|decent|helpful|impressive|lovely|worth it|well|👍",
  meh: "so[- ]so|meh|mediocre|average|ok|okay|alright|fine|underwhelming|nothing special|nothing much|whatever|could be better|😐|🤷",
  dislike:
    "disliked|bad|terrible|awful|horrible|useless|garbage|trash|rubbish|crap|shit|shite|sucks|suck|sucked|the worst|worst|unusable|disappointing|a let ?down|annoying|no good|not worth it|hated|👎",
};
const PHRASES = (Object.keys(WORDS) as Reaction[]).flatMap((value) =>
  WORDS[value].split("|").map((words) => [value, words] as const),
);
const STRONG =
  "so+|really|very|super|insanely|crazy|absolutely|extremely|incredibly|seriously|damn|bloody|fucking|freaking|totally|genuinely|truly";
const WEAK =
  "pretty|quite|fairly|actually|just|still|kinda|kind of|sort of|rather|a bit|also|honestly|even|always|already|simply";
const THING =
  "one|app|application|tool|thing|software|piece of software|game|site|website|service|project|program|choice|option|stuff|repo|video|article|extension|plugin|library";

const VERDICT = new RegExp(
  `^(?<lead>(?:(?:${STRONG}|${WEAK}|not|never|no|that|all|too|a|an|the|my|one of the) )*)(?<word>${PHRASES.map(([, words]) => words).join("|")})(?: (?:${THING}|ones))?(?: (?:i(?:'ve| have) (?:ever )?(?:used|tried|seen|had|found)|so far|ever|out there|around|enough))?$`,
  "u",
);

const NOT_NOW =
  /^(?:what|which|who|whose|how|is|are|was|were|does|do|did|can|could|should|would|will|where|when|why|find|show|list|search|tell|any|anything|has|have|give|recommend|suggest|remind|add|save|deploy|install|make|buy|look|open|get|compare)\b/i;
// Someone else's words are never the owner's opinion.
const REPORTED =
  /\b(?:said|says|told me|heard|reckons?|claims?|apparently|supposedly|allegedly|according to)\b|^(?:someone|somebody|everyone|everybody|people|they|he|she|the (?:readme|docs|author|reviews?)|reviews?|my (?!take\b|favou?rite\b|go-to\b)\w+ (?:loves?|likes?|hates?|thinks?))\b/i;
const UNSURE =
  /\b(?:might|maybe|perhaps|probably|possibly|not sure|unsure|hopefully|supposed to|would|will|should|if|wonder|looks?|seems?|sounds?|wish|want|wanted|need|hope|i'll|i'd|going to|trying to|looking for)\b/i;
const OPENING =
  /^(?:actually|now(?= )|hmm+|well|honestly|yeah|yep|nah|oh|wow|btw|update|also|and|tbh|ngl|man|by the way|i (?:must|have to|gotta) say|i think|i thought|i reckon|i found|i find|imo|imho|in my opinion|i(?:'ve)? changed my mind|(?:ok|okay|so|no)(?=,| (?:i|i'm|this|that|it|it's|the|turns)\b)|turns out|my take(?: on (?=.+:))?)\b[\s,:]*/i;
const TRAILING =
  /(?:[\s,]+(?:now|today|again|these days|anymore|any more|for me|to me|honestly|tbh|btw|lol|haha|though|so much|a lot|overall|in general|for real|right now|as well|too|really|so far))+$/i;
// What follows "for" isn't always what it's used for.
const NO_SCOPE =
  /^(?:me|now|real|sure|free|once|ever|years|months|weeks|days|the (?:price|money|most part|win)|what it is|a (?:while|change)|it|this|that)$/i;

const POINTER = new RegExp(
  `^(?:it|this|that|them|these|those|(?:this|that|the) (?:${THING}))$`,
  "i",
);
const PLACES =
  "first second third fourth fifth sixth seventh eighth ninth tenth".split(" ");
const PLACE = new RegExp(
  `^(?:(?:the|number|no|option|item|result) )*(?:(?<word>${PLACES.join("|")}|last)|#?(?<number>\\d{1,2})(?:st|nd|rd|th)?)(?: (?:${THING}|result|item))?$`,
  "i",
);

function subjectOf(raw: string, loose: boolean): Subject | null {
  const text = raw.trim().replace(/[.,!:;]+$/, "");
  if (!text || POINTER.test(text)) return { by: "pointer" };
  const { word, number } = PLACE.exec(text)?.groups ?? {};
  if (word)
    return {
      by: "place",
      place: /last/i.test(word) ? -1 : PLACES.indexOf(word.toLowerCase()) + 1,
    };
  // A bare number could be a year or a version.
  if (number && /^(?:the|number|no|option|item|result|#)/i.test(text))
    return { by: "place", place: Number(number) };
  if (text.split(/\s+/).length > 7) return null;
  const article = /^(?:the|its|their|my) /i.test(text);
  return {
    by: "name",
    name: text.replace(/^(?:the|its|their|my|this|that) /i, ""),
    loose,
    article,
  };
}

/** "Sooo gooood" is so good, but a word may well have two of a letter. */
function unstretch(text: string) {
  let stretched = false;
  const known = new RegExp(
    `^(?:${[STRONG, WEAK, ...PHRASES.map(([, words]) => words)].join("|")})$`,
  );
  const words = text.split(" ").map((word) => {
    if (!/(\p{L})\1\1/u.test(word)) return word;
    stretched = true;
    const twice = word.replace(/(\p{L})\1{2,}/gu, "$1$1");
    const once = word.replace(/(\p{L})\1{2,}/gu, "$1");
    return known.test(twice) ? twice : once;
  });
  return { text: words.join(" "), stretched };
}

function ratingOf(text: string): Reaction | null {
  const [, score, out] =
    /^(?:a )?(?:solid )?(\d{1,2})\s*(?:\/|out of)\s*(5|10)$/.exec(text) ?? [];
  if (!out) return null;
  const share = Number(score) / Number(out);
  return share > 1
    ? null
    : share >= 0.9
      ? "love"
      : share >= 0.7
        ? "like"
        : share >= 0.5
          ? "meh"
          : "dislike";
}

/** What an adjective comes to, or null when it isn't clearly a verdict. */
function verdictOf(raw: string, negated = false): Reaction | null {
  const loud = /\b\p{Lu}{4,}\b/u.test(raw);
  const { text, stretched } = unstretch(raw.toLowerCase().trim());
  const score = ratingOf(text);
  if (score) return score;
  // "Couldn't be better" and the like say the opposite of their words.
  if (negated && /^be (?:better|happier)$/.test(text)) return "love";
  const groups = VERDICT.exec(text)?.groups;
  if (!groups) return null;
  const { lead } = groups;
  const word = groups.word;
  const base = PHRASES.find(([, words]) =>
    new RegExp(`^(?:${words})$`, "u").test(word),
  )![0];
  const not = negated !== /\b(?:not|never|no)\b/.test(lead);
  const strong = new RegExp(`\\b(?:${STRONG})\\b`).test(lead);
  if (not) {
    if (base === "dislike") return "like";
    if (base === "meh") return null;
    return base === "love" ||
      strong ||
      /\b(?:that|all|too|quite)\b/.test(lead) ||
      word === "impressive"
      ? "meh"
      : "dislike";
  }
  return base === "like" && (strong || loud || stretched) ? "love" : base;
}

const CLAUSES = new RegExp(
  `\\s*[,;.!]*\\s+\\b(?:but|although|though|however|except|yet)\\b[\\s,]*(?!$)|[;!]+\\s+|\\.\\s+|,\\s+(?:and\\s+)?|\\s+and\\s+(?=(?:it|it's|they|its|i|love|hate|(?:(?:${STRONG}|${WEAK}|not) )*(?:${PHRASES.map(
    ([, words]) => words,
  )
    .filter((words) => /^\w/.test(words))
    .join("|")}) (?:for|at|as|with))\\b)`,
  "i",
);

interface Clause {
  subject?: Subject | null;
  part?: OpinionPart;
  now: boolean;
}

/** Splits off what something is good or bad for. */
function withScope(text: string) {
  const [, rest, scope] =
    /^(.*?)\s+(?:for|at|as an?|when|with|in|on)\s+(.+)$/i.exec(text) ?? [];
  if (!scope) return { rest: text };
  if (NO_SCOPE.test(scope)) return { rest };
  return { rest, scope: scope.replace(/^(?:the|my|doing) /i, "").trim() };
}

function readVerdict(raw: string, negated = false): OpinionPart | null {
  let text = raw.replace(TRAILING, "").trim();
  for (const piece of [text, ...text.split(/\s+and\s+/i)]) {
    const whole = verdictOf(piece.replace(TRAILING, ""), negated);
    if (whole) return { value: whole };
    const { rest, scope } = withScope(piece);
    const value = verdictOf(rest.replace(TRAILING, ""), negated);
    if (value) return { value, scope };
  }
  return null;
}

const VERB = new RegExp(
  `^(?<me>i(?:'ve)? )?(?<lead>(?:(?:${STRONG}|${WEAK}|do|have|been) )*)(?<not>don't|didn't|do not|did not|never|no longer|not)? ?(?:(?:${STRONG}|even|actually) )*(?<verb>lo+ve|loved|loving|adore|like|liked|enjoy|enjoyed|hate|hated|dislike|disliked|can't stand|can't live without)\\b ?(?<rest>.*)$`,
  "i",
);
const PREFER =
  /^(?:i )?(?:(?:really|still|much|now|actually|definitely) )*(?:prefer|preferred) (?<a>.+?) (?:over|to|than|instead of) (?<b>.+)$/i;
const BETTER =
  /^(?<a>.+?)(?:'s| is| was| works| worked) (?:(?:so )?much |way |a lot |far |just )*better than (?<b>.+)$/i;
const COPULA =
  /(?<not>\s(?:isn't|wasn't|aren't|weren't|ain't|couldn't|is not|was not))\s|(?:'s|\s(?:is|was|are|were|feels|felt|turned out to be|turned out|has been|works|worked|runs))\s/gi;
const TRIED =
  /^(?:i(?:'ve)? )?(?:(?:just|finally|only|now) )*(?:tried|used|tested|been using|installed|watched|played|read|finished)(?: out)? (.+)$/i;

function readClause(raw: string, first: boolean): Clause | null {
  let text = raw.trim().replace(/[.!,\s]+$/, "");
  while (OPENING.test(text) && text.replace(OPENING, ""))
    text = text.replace(OPENING, "");
  if (!text) return null;
  const now = /\b(?:now|these days|any ?more|no longer)\b/i.test(raw);

  const compared = (PREFER.exec(text) ?? BETTER.exec(text))?.groups;
  if (compared) {
    const { rest, scope } = withScope(compared.b);
    const subject = subjectOf(compared.a, false);
    return (
      subject && {
        subject,
        part: { versus: rest.replace(TRAILING, "").slice(0, 120), scope },
        now,
      }
    );
  }

  const verb = VERB.exec(text)?.groups;
  if (verb) {
    const object = verb.rest.replace(TRAILING, "").trim();
    const { rest, scope } = withScope(object);
    const what = rest.replace(/^(?:using|playing|watching|reading) /i, "");
    const subject = subjectOf(what, !verb.me);
    // "Like Rackward but for Macs" is a comparison, not a verdict.
    const bare =
      !verb.me && /^like$/i.test(verb.verb) && subject?.by === "name";
    if (!bare && !/^(?:how|that|when|what|to|the way|the idea)\b/i.test(what)) {
      const word = unstretch(verb.verb.toLowerCase()).text;
      const love = /^(?:lo+v|ador|can't live)/.test(word);
      const good = love || /^(?:like|enjoy)/.test(word);
      const strong = new RegExp(`\\b(?:${STRONG})\\b`, "i").test(verb.lead);
      const value: Reaction = verb.not
        ? love || !good
          ? "meh"
          : "dislike"
        : love || (good && (strong || /so much|a lot/i.test(verb.rest)))
          ? "love"
          : good
            ? "like"
            : "dislike";
      return subject && { subject, part: { value, scope }, now };
    }
    return null;
  }

  const rated =
    /^(?:rate|mark|call|set) (.+?) (?:as |to |a |is )?(\S+(?: (?:it|out of \d+))?)$/i.exec(
      text,
    ) ?? /^(.{2,80}?)\s*(?::|=|→|\s[–—-]\s)\s*(.+)$/.exec(text);
  const said = rated && readVerdict(rated[2].replace(/ it$/i, ""));
  if (said) {
    const subject = subjectOf(rated[1], false);
    return subject && { subject, part: said, now };
  }

  let named: string | undefined;
  for (const match of ` ${text}`.matchAll(COPULA)) {
    const before = ` ${text}`.slice(0, match.index).trim();
    const after = ` ${text}`.slice(match.index + match[0].length);
    const part = readVerdict(after, !!match.groups?.not);
    if (!before) break;
    if (part) {
      const subject = subjectOf(before, false);
      return subject && { subject, part, now };
    }
    named ??= before;
  }

  const tried = TRIED.exec(text)?.[1];
  if (tried) return { subject: subjectOf(tried, false), now };

  // On its own, "fine" or "nice" is just an answer.
  const alone = readVerdict(text);
  if (alone)
    return !first ||
      (alone.value !== "like" &&
        !/^(?:ok|okay|fine|alright|whatever|perfect|great|awesome|excellent)$/i.test(
          text,
        ))
      ? { part: alone, now }
      : null;
  return named === undefined ? null : { subject: subjectOf(named, false), now };
}

/**
 * Reads what the owner thinks of something from their own words. Questions,
 * other people's views and guesses are none, and neither is anything unclear.
 */
export function readFeedback(raw: string): Feedback | null {
  const quotes: string[] = [];
  const text = raw
    .trim()
    .replace(/[‘’]/g, "'")
    .replace(/["“]([^"”]+)["”]/g, (_all, quote: string) => {
      quotes.push(quote);
      return `\u2039${quotes.length - 1}\u203a`;
    })
    .replace(/\s+/g, " ");
  if (!text || text.length > 600 || /\?\s*$/.test(text)) return null;
  const unquote = (words: string) =>
    words.replace(/\u2039(\d+)\u203a/g, (_all, n: string) => quotes[Number(n)]);
  let plain = text;
  while (OPENING.test(plain) && plain.replace(OPENING, ""))
    plain = plain.replace(OPENING, "");
  if (NOT_NOW.test(plain) || REPORTED.test(plain) || UNSURE.test(plain))
    return null;

  const clauses = text.split(CLAUSES).filter((clause) => clause.trim());
  let about: Subject | undefined;
  const parts = new Map<string, OpinionPart>();
  let first = true;
  for (const clause of clauses) {
    const read = readClause(clause, first);
    first = false;
    if (!read) continue;
    let scope = read.part?.scope ?? "";
    const { subject } = read;
    if (subject && subject.by !== "pointer") {
      if (!about || about.by === "pointer") {
        // "Love the app, hate the subscription" is about one app.
        if (about && subject.by === "name" && subject.article)
          scope = subject.name;
        else about = subject;
      } else if (subject.by === "name" && subject.article) scope = subject.name;
      else if (
        subject.by !== about.by ||
        JSON.stringify(subject) !== JSON.stringify(about)
      )
        return null;
    } else about ??= { by: "pointer" };
    if (!read.part) continue;
    scope = unquote(scope).slice(0, 80);
    const known = parts.get(scope.toLowerCase());
    const part = {
      ...read.part,
      scope,
      ...(read.part.versus && { versus: unquote(read.part.versus) }),
    };
    if (!known || read.now) parts.set(scope.toLowerCase(), part);
    else if (known.value && part.value) {
      const good = (value: Reaction) => value === "love" || value === "like";
      // One good and one bad word leave no clear verdict on the whole.
      if (good(known.value) && part.value === "dislike") known.value = null;
      else if (known.value === "dislike" && good(part.value))
        known.value = null;
    }
  }
  if (!about || !parts.size) return null;
  if (about.by === "name") {
    about = { ...about, name: unquote(about.name) };
    if (!/[\p{L}\p{N}]/u.test(about.name)) return null;
  }
  return { about, parts: [...parts.values()] };
}
