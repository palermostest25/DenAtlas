import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";

import {
  databaseCatalog,
  getEvidenceById,
  queryDatabase,
  setTagRule,
  tagRules,
} from "@karakeep/db/atlas";
import { basePlan, countItems } from "@karakeep/db/atlasCount";
import type { CountPlan, CountResult, Status } from "@karakeep/db/atlasCount";
import {
  itemOf,
  organisation,
  saveOrganisation,
} from "@karakeep/db/atlasItems";
import type { Share } from "@karakeep/db/atlasItems";
import {
  allowMatch,
  applyMatches,
  chooseLead,
  confirmRelation,
  dressRecords,
  findByLink,
  findByName,
  findItem,
  keepApart,
  linkItems,
  listMatches,
  nameOf,
  recentChanges,
  relatedTo,
  repoFacts,
  scanLibrary,
  takeOut,
  undoChange,
} from "@karakeep/db/atlasProjects";
import type { ItemRecord, Named } from "@karakeep/db/atlasProjects";
import {
  clearStatements,
  forgetStatements,
  NoSuchItemError,
  opinionsOf,
  REACTIONS,
  say,
  settleStatement,
  statementsToReview,
  undoStatements,
} from "@karakeep/db/atlasStatements";
import type { OpinionFilter, Statement } from "@karakeep/db/atlasStatements";

import { readFeedback } from "./atlasFeedback";
import type { OpinionPart, Subject } from "./atlasFeedback";
import { findLinks, linkUse } from "./atlasLinks";
import { sensitive } from "./atlasModels";
import { readQuestion, readRecall } from "./atlasQuestions";
import { enrichRepos, repoStatus, rereadRepos } from "./atlasRepos";
import { nameIn } from "./atlasResolve";
import { openTodos, todoistConnected } from "./atlasTodoist";

export interface Asker {
  db: Pick<Database.Database, "prepare" | "exec">;
  owner: string;
  /** What whoever asks may see. Applied before anything is grouped. */
  share: Share;
  /** Nothing at all may be written, not even which list was shown. */
  frozen?: boolean;
}

// ---------------------------------------------------------------- counting

/** How a count came about, for someone reading it without the app. */
export interface CountAnswer extends CountResult {
  kind: "count";
  /** Stands for this very list in a follow-up. */
  id: string | null;
  /** The item alternatives were wanted to. */
  to: Named | null;
  /** The alternatives only share tags. Nobody said that's what they are. */
  guessed: boolean;
  /** Open to-dos couldn't all be read. */
  partial: boolean;
  /** Connected services are left out for whoever is asking. */
  restricted: boolean;
  answer: string;
}

const KEPT_LISTS = 40;

function timezoneOf({ db, owner }: Asker) {
  const row = db.prepare("SELECT timezone FROM user WHERE id=?").get(owner) as
    | { timezone: string | null }
    | undefined;
  const zone = row?.timezone;
  // UTC is only what nobody has changed yet, so the server's own is closer.
  return zone && zone !== "UTC"
    ? zone
    : Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The items open to-dos are about, by their links or else their exact name. */
async function onTheList({ db, owner, share }: Asker) {
  const found = new Set<string>();
  // To-dos are a connected service like any other.
  if (share !== "all" || !todoistConnected(owner))
    return { found, partial: true };
  try {
    for (const todo of await openTodos(owner)) {
      const links = findLinks(`${todo.content}\n${todo.description ?? ""}`);
      const linked = links
        .filter((link) => linkUse(link.url) === "save")
        .flatMap((link) => findByLink(db, owner, link.url));
      if (linked.length) for (const { item } of linked) found.add(item);
      else {
        const { name } = nameIn(
          todo.content.replace(/^(?:re)?deploy\s+/i, "install "),
        );
        const { exact } = name
          ? findByName(db, owner, name)
          : { exact: [] as Named[] };
        if (exact.length === 1) found.add(exact[0].item);
      }
    }
    return { found, partial: false };
  } catch {
    return { found, partial: true };
  }
}

const STATUS_WORDS: Record<Status, string> = {
  running: "running",
  stopped: "installed but stopped",
  removed: "removed",
  undeployed: "confirmed undeployed",
  unknown: "without a verified deployment status",
};
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
const verb = (count: number) => (count === 1 ? "is" : "are");

function ago(at: string, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - Date.parse(at)) / 60_000));
  if (minutes < 90) return plural(minutes, "minute");
  const hours = Math.round(minutes / 60);
  return hours < 48
    ? plural(hours, "hour")
    : plural(Math.round(hours / 24), "day");
}

/** The answer in words. The web app writes its own from the same numbers. */
function describeCount(result: Omit<CountAnswer, "answer">, listed = 20) {
  const { plan, breakdown, matched, total } = result;
  const what = [
    plan.homelab ? "homelab" : "",
    plan.topic.join(" or "),
    plan.from === "network" ? "app" : "project",
  ]
    .filter(Boolean)
    .join(" ");
  const lines: string[] = [];
  const { statuses } = plan;
  const asked = new Set(statuses);
  if (plan.unit === "instances")
    lines.push(
      `**${plural(result.instances, "container, virtual machine or app", "containers, virtual machines and apps")}** across ${plural(matched, what)}.`,
    );
  else if (asked.has("undeployed")) {
    lines.push(
      breakdown.undeployed
        ? `**${plural(breakdown.undeployed, what)} ${verb(breakdown.undeployed)} confirmed undeployed.**`
        : `I can’t confirm any undeployed ${what}s yet.`,
    );
    if (breakdown.unknown)
      lines.push(
        `${breakdown.undeployed ? "Another " : ""}**${breakdown.unknown} ${breakdown.unknown === 1 ? "has" : "have"} no verified deployment status**.`,
      );
    if (asked.has("removed") && breakdown.removed)
      lines.push(
        `**${breakdown.removed}** ${breakdown.removed === 1 ? "was" : "were"} deployed before and removed.`,
      );
  } else
    lines.push(
      `**${plural(matched, what)}**${statuses.length ? ` ${verb(matched)} ${statuses.map((one) => STATUS_WORDS[one]).join(" or ")}` : ""}${plan.where ? ` on ${plan.where}` : ""}.`,
    );
  const known = (Object.keys(breakdown) as Status[]).filter(
    (one) => breakdown[one],
  );
  if (total && known.length)
    lines.push(
      `Of ${plural(total, what)}: ${known.map((one) => `${breakdown[one]} ${STATUS_WORDS[one]}`).join(", ")}.`,
    );
  if (result.borderline && !plan.borderline)
    lines.push(
      `${plural(result.borderline, "more item")} may or may not belong in a homelab.`,
    );
  if (result.to)
    lines.push(
      result.guessed
        ? `These share tags with ${result.to.title}. Nothing says they are alternatives.`
        : `Alternatives to ${result.to.title}.`,
    );
  const read = result.coverage.flatMap((one) => one.okAt ?? []).sort();
  const stale = result.coverage.filter((one) => one.stale);
  if (result.restricted)
    lines.push(
      "What runs at home isn’t shared here, so the deployment status can be incomplete.",
    );
  else if (read.length)
    lines.push(`The last successful inventory was ${ago(read.at(-1)!)} ago.`);
  else lines.push("No inventory has been read yet.");
  if (stale.length)
    lines.push(`Not up to date: ${stale.map((one) => one.label).join(", ")}.`);
  if (plan.todo && result.partial)
    lines.push("Open to-dos couldn’t all be read, so some may be missing.");
  const rows = result.items.slice(0, listed).map((row) => {
    const name = row.url ? `[${row.title}](${row.url})` : row.title;
    const words = row.words ? ` “${row.words.slice(0, 200)}”` : "";
    return `- ${name}: ${STATUS_WORDS[row.status]}${words}`;
  });
  if (result.items.length > listed)
    rows.push(`- and ${result.items.length - listed} more`);
  return `${lines.join(" ")}${rows.length ? `\n\n${rows.join("\n")}` : ""}`;
}

/** Answers a checked plan with exact numbers. It only reads. */
export async function answerCount(
  asker: Asker,
  change: Partial<CountPlan>,
  { same }: { same?: string[] } = {},
): Promise<CountAnswer> {
  const { db, owner, share } = asker;
  const plan: CountPlan = { ...basePlan, ...change };
  let only = same;
  let partial = false;
  if (plan.todo) {
    const list = await onTheList(asker);
    partial = list.partial;
    const ids = list.found;
    if (plan.todo === "any")
      for (const from of ["saved", "network"] as const)
        for (const { item } of countItems(
          db,
          owner,
          { todo: "any", from },
          { share },
        ).items)
          ids.add(item);
    only = [...ids].filter((id) => !same || same.includes(id));
  }
  const to = plan.like ? nameOf(db, owner, plan.like, share) : null;
  let guessed = false;
  const run = (like: string) =>
    countItems(db, owner, { ...plan, like, todo: "" }, { share, only });
  let result = run(plan.like);
  if (
    plan.like &&
    !countItems(db, owner, { like: plan.like }, { share }).total
  ) {
    guessed = true;
    const alike = relatedTo(db, owner, plan.like, share, 20)
      .filter((one) => one.kind === "similar")
      .map((one) => one.item);
    only = alike.filter((id) => !only || only.includes(id));
    result = run("");
  }
  result.plan = plan;

  let id: string | null = null;
  if (!asker.frozen) {
    id = randomUUID();
    db.prepare(
      "INSERT INTO atlasQueries(id,owner,plan,items,createdAt) VALUES (?,?,?,?,?)",
    ).run(
      id,
      owner,
      JSON.stringify({ plan, share }),
      JSON.stringify(result.items.map((row) => row.item)),
      result.asOf,
    );
    db.prepare(
      `DELETE FROM atlasQueries WHERE owner=? AND id NOT IN (
         SELECT id FROM atlasQueries WHERE owner=? ORDER BY createdAt DESC,rowid DESC LIMIT ${KEPT_LISTS})`,
    ).run(owner, owner);
  }
  const answer = {
    ...result,
    kind: "count" as const,
    id,
    to,
    guessed,
    partial,
    restricted: share !== "all",
  };
  return { ...answer, answer: describeCount(answer) };
}

/** An earlier list, for the same owner and no more than they could see then. */
function earlier({ db, owner, share }: Asker, id: string) {
  const row = db
    .prepare("SELECT plan,items FROM atlasQueries WHERE owner=? AND id=?")
    .get(owner, id) as { plan: string; items: string } | undefined;
  if (!row) return null;
  const saved = JSON.parse(row.plan) as { plan: CountPlan; share: Share };
  if (share !== "all" && saved.share !== share) return null;
  return { plan: saved.plan, items: JSON.parse(row.items) as string[] };
}

/** Opens an earlier list again, in its own order, with today's status. */
export async function reopenCount(asker: Asker, id: string) {
  const list = earlier(asker, id);
  if (!list) return null;
  const { unit, from, where } = list.plan;
  const answer = await answerCount(
    { ...asker, frozen: true },
    { unit, from, where },
    { same: list.items },
  );
  const place = new Map(list.items.map((item, index) => [item, index]));
  answer.items.sort((a, b) => place.get(a.item)! - place.get(b.item)!);
  return { ...answer, plan: list.plan, id };
}

// ---------------------------------------------------------------- opinions

export interface OpinionReply {
  kind: "opinion";
  answer: string;
  /** What was saved, as read back from the database. */
  saved?: Named & {
    requestId: string;
    revision: number;
    verdict: string | null;
    parts: Statement[];
  };
  /** Which one is meant has to be picked first. Nothing is saved yet. */
  choices?: Named[];
  /** Nothing saved goes by this name. */
  missing?: string;
  draft?: { requestId: string; parts: OpinionPart[]; words: string };
}

const REACTION_NAMES: Record<string, string> = {
  love: "Love it",
  like: "Like it",
  meh: "Meh",
  dislike: "Dislike",
};

function saveOpinion(
  { db, owner, share }: Asker,
  target: Named,
  draft: NonNullable<OpinionReply["draft"]>,
  origin: string,
): OpinionReply {
  const { item, saved } = say(db, owner, {
    requestId: draft.requestId,
    item: target.item,
    parts: draft.parts,
    words: draft.words,
    origin,
  });
  const { verdict, revision } = opinionsOf(db, owner, item);
  const named = nameOf(db, owner, item, share) ?? target;
  const what = saved
    .map((one) => {
      const name = one.value
        ? REACTION_NAMES[one.value]
        : one.versus
          ? `your preference over ${one.versus}`
          : "your note";
      return `**${name}**${one.scope ? ` (${one.scope})` : ""}`;
    })
    .join(" and ");
  return {
    kind: "opinion",
    answer: `Saved ${what} for ${named.title}.`,
    saved: {
      ...named,
      requestId: draft.requestId,
      revision,
      verdict,
      parts: saved,
    },
  };
}

type Found =
  | { target: Named; scope?: string }
  | { choices: Named[] }
  | { missing: string }
  | null;

/** Works out which saved item is meant, and never settles for a guess. */
function resolve(
  { db, owner, share }: Asker,
  about: Subject,
  { selected, shown = [] }: { selected?: string; shown?: string[] },
): Found {
  const named = (item: string | undefined) =>
    item ? nameOf(db, owner, item, share) : null;
  const options = () => shown.slice(0, 6).flatMap((item) => named(item) ?? []);
  const open = named(selected);
  if (about.by === "pointer") {
    if (open) return { target: open };
    const choices = options();
    return choices.length === 1 ? { target: choices[0] } : { choices };
  }
  if (about.by === "place") {
    const target = named(
      shown.at(about.place < 0 ? about.place : about.place - 1),
    );
    return target ? { target } : { choices: options() };
  }
  const { name } = about;
  if (/^https?:\/\//i.test(name)) {
    const found = findByLink(db, owner, name, share);
    if (found.length === 1) return { target: found[0] };
    return found.length ? { choices: found } : { missing: name };
  }
  let found = findByName(db, owner, name, share);
  const short = name.replace(
    /\s+(?:app|application|tool|software|site|website|service|game|repo|project)$/i,
    "",
  );
  if (!found.exact.length && short !== name) {
    const other = findByName(db, owner, short, share);
    if (other.exact.length || !found.close.length) found = other;
  }
  if (found.exact.length === 1) return { target: found.exact[0] };
  if (found.exact.length)
    // Several share the name, unless one of them is the one that's open.
    return found.exact.some((one) => one.item === open?.item)
      ? { target: open! }
      : { choices: found.exact };
  // "The interface is awful" is about a part of what's open.
  if (about.article && open) return { target: open, scope: name };
  if (about.loose) return null;
  return found.close.length ? { choices: found.close } : { missing: name };
}

// ---------------------------------------------------------------- the box

export const contextSchema = z.object({
  /** So that sending it twice saves it once. */
  requestId: z.uuid().optional(),
  /** The answer before this one, and what it showed, in that order. */
  prior: z.string().max(64).optional(),
  shown: z.array(z.string().max(128)).max(200).optional(),
  selected: z.string().max(128).optional(),
});
type Context = z.infer<typeof contextSchema>;

export interface RecallReply {
  kind: "recall";
  answer: string;
  records: ItemRecord[];
  opinions: OpinionFilter[];
}

/** Answers a question about how many or which, in words. It only reads. */
export async function askCount(
  asker: Asker,
  question: string,
  prior?: string,
): Promise<CountAnswer | null> {
  const list = prior ? earlier(asker, prior) : null;
  const asked = readQuestion(question, {
    prior: !!list,
    timezone: timezoneOf(asker),
  });
  if (!asked) return null;
  if (asked.same && prior) return reopenCount(asker, prior);
  const plan = { ...(asked.follows ? list?.plan : undefined), ...asked.plan };
  if (asked.like) {
    const found = resolve(
      asker,
      { by: "name", name: asked.like, loose: true, article: false },
      {},
    );
    if (!found || !("target" in found)) return null;
    plan.like = found.target.item;
  }
  return answerCount(asker, plan);
}

/**
 * Handles what needs no AI: an opinion, a question about how many or which,
 * or something the owner remembers by what they thought of it. Null leaves it
 * to an ordinary search.
 */
export async function converse(
  asker: Asker,
  question: string,
  context: Context = {},
  /** With filters on, a question is about what they leave. */
  filtered = false,
): Promise<CountAnswer | OpinionReply | RecallReply | null> {
  const { db, owner, share } = asker;
  const list = context.prior ? earlier(asker, context.prior) : null;

  const feedback = readFeedback(question);
  if (feedback) {
    const found = resolve(asker, feedback.about, {
      selected: context.selected,
      shown: context.shown ?? list?.items,
    });
    const parts =
      found && "target" in found && found.scope
        ? feedback.parts.map((part) => ({
            ...part,
            scope: part.scope || found.scope,
          }))
        : feedback.parts;
    const draft = {
      requestId: context.requestId ?? randomUUID(),
      parts,
      words: question,
    };
    if (found && "target" in found)
      return asker.frozen
        ? {
            kind: "opinion",
            answer: "DenAtlas is read-only right now, so nothing was saved.",
            draft,
          }
        : saveOpinion(asker, found.target, draft, "chat");
    if (found && "missing" in found)
      return {
        kind: "opinion",
        answer: `Nothing saved is called “${found.missing}”. Nothing was changed.`,
        missing: found.missing,
        draft,
      };
    if (found)
      return {
        kind: "opinion",
        answer: found.choices.length
          ? `Which one do you mean? Nothing is saved yet.\n\n${found.choices.map((one) => `- ${one.title}`).join("\n")}`
          : "Which one do you mean? Say its name, or open it first. Nothing is saved yet.",
        choices: found.choices,
        draft,
      };
  }

  if (filtered) return null;
  const counted = await askCount(asker, question, context.prior);
  if (counted) return counted;

  const clue = readRecall(question);
  if (clue) {
    const { records } = queryDatabase(db, owner, {
      q: clue.q,
      opinions: clue.opinions,
      includeBookmarks: false,
      share,
      limit: 10,
    });
    const found = dressRecords(db, owner, records, share)
      .filter((record) => !sensitive(JSON.stringify(record)))
      // What they loved comes before what they only liked.
      .sort(
        (a, b) => Number(b.verdict === "love") - Number(a.verdict === "love"),
      );
    // Without other words, it's only about opinions, and nobody else knows.
    if (!found.length && !clue.q && clue.opinions.length)
      return {
        kind: "recall",
        opinions: clue.opinions,
        records: [],
        answer: "You haven’t said that about anything saved.",
      };
    if (found.length)
      return {
        kind: "recall",
        opinions: clue.opinions,
        records: found,
        answer: found
          .slice(0, 5)
          .map((record, index) => {
            const said = record.words?.[0];
            const verdict = REACTION_NAMES[record.verdict ?? ""];
            return `- ${record.url ? `[${record.title}](${record.url})` : record.title}${verdict ? `: ${verdict}` : ""}${said ? `. You said “${said.slice(0, 300)}”` : ""} [${index + 1}]`;
          })
          .join("\n"),
      };
  }
  return null;
}

// ---------------------------------------------------------------- one item

const part = z.strictObject({
  value: z.enum(REACTIONS).nullish(),
  scope: z.string().trim().max(80).optional(),
  versus: z.string().trim().max(120).optional(),
});
const item = z.string().min(1).max(128);
const requestId = z.uuid();
const expected = z.number().int().min(0).optional();

export const markSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("rate"),
    requestId,
    item,
    parts: z.array(part).min(1).max(6),
    words: z.string().trim().max(2000).default(""),
    expected,
    /** When it was really said, for something found in an older note. */
    saidAt: z.iso.datetime().optional(),
  }),
  z.strictObject({
    action: z.literal("mark"),
    requestId,
    item,
    kind: z.enum(["deploy", "homelab"]),
    value: z.enum(["undeployed", "in", "out"]),
    expected,
  }),
  z.strictObject({
    action: z.literal("clear"),
    requestId,
    item,
    kind: z.enum(["opinion", "deploy", "homelab"]).default("opinion"),
    expected,
  }),
  z.strictObject({ action: z.literal("undo"), requestId }),
  z.strictObject({ action: z.literal("forget"), item }),
  z.strictObject({
    action: z.literal("settle"),
    id: z.string().max(64),
    item,
  }),
]);

/** Saves what the owner said with a control, and reads it back. */
export function markItem(
  asker: Asker,
  body: z.infer<typeof markSchema>,
  origin: string,
) {
  const { db, owner, share } = asker;
  // Nobody can change what they aren't shown.
  if (
    "item" in body &&
    !nameOf(db, owner, itemOf(db, owner, body.item) ?? "", share)
  )
    throw new NoSuchItemError();
  switch (body.action) {
    case "rate":
      say(
        db,
        owner,
        {
          requestId: body.requestId,
          item: body.item,
          parts: body.parts,
          words: body.words,
          expected: body.expected,
          origin,
        },
        body.saidAt,
      );
      break;
    case "mark":
      say(db, owner, {
        requestId: body.requestId,
        item: body.item,
        kind: body.kind,
        parts: [{ value: body.value }],
        expected: body.expected,
        origin,
      });
      break;
    case "clear":
      clearStatements(
        db,
        owner,
        body.item,
        body.requestId,
        body.kind,
        body.expected,
      );
      break;
    case "undo":
      return { undone: undoStatements(db, owner, body.requestId) };
    case "forget":
      return { forgotten: forgetStatements(db, owner, body.item) };
    case "settle":
      settleStatement(db, owner, body.id, body.item);
      break;
  }
  return itemDetail(asker, body.item);
}

/** Asks whether something that wasn't plain is an opinion at all. */
export function suggestOpinion(
  { db, owner, share }: Asker,
  question: string,
  { about, reaction }: { about: string; reaction: string },
  context: Context,
): OpinionReply | null {
  const value = REACTIONS.find((one) => one === reaction);
  if (!value) return null;
  const found = about
    ? findByName(db, owner, about, share)
    : { exact: [], close: [] };
  const open = context.selected
    ? nameOf(db, owner, context.selected, share)
    : null;
  const choices = found.exact.length
    ? found.exact
    : found.close.length
      ? found.close
      : open
        ? [open]
        : [];
  if (!choices.length) return null;
  return {
    kind: "opinion",
    answer: `Shall I save **${REACTION_NAMES[value]}**? Nothing is saved until you pick what it’s about.\n\n${choices.map((one) => `- ${one.title}`).join("\n")}`,
    choices,
    draft: {
      requestId: context.requestId ?? randomUUID(),
      parts: [{ value }],
      words: question,
    },
  };
}

/** Everything known about one item, by any id it ever had. */
export function itemDetail({ db, owner, share }: Asker, id: string) {
  const record = findItem(
    db,
    owner,
    id,
    (evidenceId) => getEvidenceById(db, owner, evidenceId),
    share,
  );
  if (!record) return null;
  const only = [record.id];
  const status =
    countItems(db, owner, {}, { share, only }).items[0] ??
    countItems(
      db,
      owner,
      { from: "network", unit: "instances" },
      { share, only },
    ).items[0] ??
    null;
  const marks = db
    .prepare(
      `SELECT s.id,s.requestId,s.kind,s.value,s.createdAt FROM atlasStatements s
       WHERE s.owner=? AND s.state='current' AND s.kind IN ('deploy','homelab')
         AND s.evidenceId IN (SELECT value FROM json_each(?)) ORDER BY s.createdAt DESC`,
    )
    .all(
      owner,
      JSON.stringify(record.sources?.map((one) => one.evidenceId) ?? []),
    ) as Pick<Statement, "id" | "requestId" | "kind" | "value" | "createdAt">[];
  return {
    record,
    /** Made of several saves that can be taken apart again. */
    grouped: !!db
      .prepare("SELECT 1 FROM atlasProjects WHERE owner=? AND id=?")
      .get(owner, record.id),
    opinions: opinionsOf(db, owner, record.id),
    status: status && {
      status: status.status,
      reason: status.reason,
      asOf: status.asOf,
      fit: status.fit,
      fitWhy: status.fitWhy,
      category: status.category,
      instances: status.instances,
    },
    marks,
    related: relatedTo(db, owner, record.id, share),
    repos: repoFacts(db, owner, record.id),
  };
}
export type ItemDetail = NonNullable<ReturnType<typeof itemDetail>>;

// ------------------------------------------------------------ organisation

const id = z.string().min(1).max(64);
export const organiseSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("scan") }),
  z.strictObject({
    action: z.literal("apply"),
    ids: z.array(id).min(1).max(500),
  }),
  z.strictObject({ action: z.literal("separate"), id }),
  z.strictObject({ action: z.literal("allow"), id }),
  z.strictObject({ action: z.literal("undo"), id }),
  z.strictObject({
    action: z.literal("take_out"),
    evidenceId: z.number().int().positive(),
  }),
  z.strictObject({ action: z.literal("link"), item, other: item }),
  z.strictObject({
    action: z.literal("lead"),
    evidenceId: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.literal("relate"),
    item,
    other: item,
    kind: z.enum([
      "alternative to",
      "related to",
      "module of",
      "runs on",
      "source code",
      "official site",
      "fork of",
      "mentioned in",
    ]),
    on: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("settings"),
    group: z.boolean().optional(),
    enrich: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal("refresh") }),
  z.strictObject({
    action: z.literal("tag"),
    tag: z.string().trim().min(1).max(40),
    /** Another tag, the same one to keep it, null to drop it, or no rule. */
    becomes: z.string().trim().min(1).max(40).nullish(),
    forget: z.boolean().optional(),
  }),
]);

/** Changes how things are grouped. Returns what the caller needs to go on. */
export function organise(
  { db, owner }: Asker,
  body: z.infer<typeof organiseSchema>,
): Record<string, unknown> {
  switch (body.action) {
    case "scan":
      scanLibrary(db, owner);
      return {};
    case "apply":
      return applyMatches(db, owner, body.ids);
    case "separate":
      return { ok: keepApart(db, owner, body.id) };
    case "allow":
      return { ok: allowMatch(db, owner, body.id) };
    case "undo":
      return { ok: undoChange(db, owner, body.id) };
    case "take_out":
      return { ok: takeOut(db, owner, body.evidenceId) };
    case "link": {
      const change = linkItems(db, owner, body.item, body.other);
      return { ok: !!change, change };
    }
    case "lead":
      return { ok: chooseLead(db, owner, body.evidenceId) };
    case "relate":
      return {
        ok: confirmRelation(
          db,
          owner,
          body.item,
          body.other,
          body.kind,
          body.on,
        ),
      };
    case "settings": {
      const { action: _action, ...change } = body;
      saveOrganisation(db, owner, change);
      if (change.enrich) void enrichRepos(db, owner);
      return {};
    }
    case "refresh":
      rereadRepos(db, owner);
      return {};
    case "tag":
      return {
        changed: setTagRule(
          db,
          owner,
          body.tag,
          body.forget ? undefined : (body.becomes ?? null),
        ),
      };
  }
}

/** Things the owner wrote before that read like an opinion, to look over. */
function olderReactions({ db, owner }: Asker, limit = 30) {
  const rows = db
    .prepare(
      `SELECT coalesce(m.projectId,e.entity) item,coalesce(rec.title,e.title) title,
         r.why,CASE WHEN r.source IN ('Manual','DenAtlas Bridge') OR r.source LIKE 'todoist:%' THEN r.raw ELSE '' END raw,
         r.source,r.createdAt
       FROM atlasReceipts r JOIN atlasEvidence e ON e.receipt=r.id AND e.owner=r.owner
       JOIN atlasMembers m ON m.evidenceId=e.evidenceId
       LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
       WHERE r.owner=? AND (r.why IS NOT NULL OR r.source='Manual' OR r.source='DenAtlas Bridge' OR r.source LIKE 'todoist:%')
         AND NOT EXISTS (SELECT 1 FROM atlasStatements s WHERE s.owner=r.owner AND s.kind='opinion' AND s.entity=e.entity)
       ORDER BY r.createdAt DESC,e.evidenceId DESC LIMIT 3000`,
    )
    .all(owner) as {
    item: string;
    title: string;
    why: string | null;
    raw: string;
    source: string;
    createdAt: string;
  }[];
  const found = [];
  const seen = new Set<string>();
  for (const { why, raw, ...row } of rows) {
    if (found.length >= limit) break;
    // A folder an import came from is written with this arrow.
    const lines = `${why?.includes("›") ? "" : (why ?? "")}\n${raw}`.split(
      "\n",
    );
    for (const line of lines) {
      const words = line.replace(/https?:\/\/\S+/g, "").trim();
      const read = words.length < 400 ? readFeedback(words) : null;
      if (!read || read.about.by === "place" || sensitive(words)) continue;
      let about: Pick<Named, "item" | "title"> = row;
      if (read.about.by === "name") {
        const { exact } = findByName(db, owner, read.about.name);
        if (exact.length !== 1) continue;
        about = exact[0];
      }
      if (seen.has(about.item)) continue;
      seen.add(about.item);
      found.push({
        item: about.item,
        title: about.title,
        source: row.source,
        createdAt: row.createdAt,
        words,
        parts: read.parts,
      });
      break;
    }
  }
  return found;
}

/** What Settings → Organisation shows. */
export function organisationView(asker: Asker) {
  const { db, owner } = asker;
  const { scan } = (db
    .prepare("SELECT scan FROM atlasOrganisation WHERE owner=?")
    .get(owner) as { scan: string } | undefined) ?? { scan: "{}" };
  const review = statementsToReview(db, owner).map((statement) => {
    const { entity } = db
      .prepare("SELECT entity FROM atlasStatements WHERE id=?")
      .get(statement.id) as { entity: string };
    const others = db
      .prepare(
        `SELECT CASE WHEN a=@entity THEN b ELSE a END other FROM atlasMatches
         WHERE owner=@owner AND state='separate' AND (a=@entity OR b=@entity) LIMIT 8`,
      )
      .all({ owner, entity }) as { other: string }[];
    const items = [entity, ...others.map(({ other }) => other)].flatMap(
      (one) => {
        const found = findItem(db, owner, one, (evidenceId) =>
          getEvidenceById(db, owner, evidenceId),
        );
        return found ? [{ item: found.id, title: found.title }] : [];
      },
    );
    return {
      ...statement,
      items: [...new Map(items.map((one) => [one.item, one])).values()],
    };
  });
  return {
    settings: organisation(db, owner),
    scan: JSON.parse(scan) as { at?: string; looked?: number },
    matches: listMatches(db, owner),
    separate: listMatches(db, owner, ["separate"], 200),
    changes: recentChanges(db, owner),
    github: repoStatus(db, owner),
    review,
    reactions: olderReactions(asker),
    tags: databaseCatalog(db, owner, false).tags,
    rules: tagRules(db, owner),
  };
}
export type OrganisationView = ReturnType<typeof organisationView>;
