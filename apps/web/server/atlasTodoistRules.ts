import { createHash } from "node:crypto";
import { z } from "zod";

import { personal, ruleProblem } from "@/lib/todoistRules";
import type { TodoistMap } from "@/lib/todoistRules";
import { overrideSchema } from "./atlasResolve";
import type { Written } from "./atlasResolve";
import type { FullTodo, TodoComment } from "./atlasTodoist";

const words = z.array(z.string().trim().min(1).max(60)).max(20).default([]);
const id = z.string().max(64).default("");
const label = z.string().max(120).default("");

/** What happens to the task once everything in it is saved. */
export const afterSchema = z.enum(["complete", "keep", "review"]);
export type After = z.infer<typeof afterSchema>;

export const ruleSchema = z.strictObject({
  id: z.string().min(1).max(40),
  name: z.string().trim().max(80).default(""),
  enabled: z.boolean().default(true),
  /** Whether a task has to meet every condition below, or just one. */
  match: z.enum(["all", "any"]).default("all"),
  // Names are kept to show what a rule meant if Todoist no longer has it.
  projectId: id,
  projectName: label,
  sectionId: id,
  sectionName: label,
  labelId: id,
  labelName: label,
  /** 1 is the most urgent, as in Todoist's apps. 0 is any. */
  priority: z.number().int().min(0).max(4).default(0),
  words,
  /** Has to be chosen on purpose, so nothing imports a project by accident. */
  wholeProject: z.boolean().default(false),
  except: z
    .strictObject({
      labels: words,
      words,
      sectionIds: z.array(z.string().max(64)).max(20).default([]),
    })
    .default({ labels: [], words: [], sectionIds: [] }),
  after: z.enum(["default", ...afterSchema.options]).default("default"),
  listId: id,
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
});
export type Rule = z.infer<typeof ruleSchema>;

const exampleText = z.strictObject({
  title: z.string().max(500),
  description: z.string().max(4000).default(""),
  comments: z.array(z.string().max(2000)).max(20).default([]),
  expected: z.string().max(500).default(""),
});
export const exampleSchema = exampleText.extend({
  id: z.string().min(1).max(40),
  enabled: z.boolean().default(true),
  /** What Reset goes back to. */
  original: exampleText,
});
export type Example = z.infer<typeof exampleSchema>;

export const configSchema = z.strictObject({
  /** The Todoist account the choices below belong to. */
  account: z.string().max(64).default(""),
  enabled: z.boolean().default(false),
  rules: z.array(ruleSchema).max(30).default([]),
  after: afterSchema.default("complete"),
  /** Seconds a task has to stay unchanged first. */
  grace: z.number().int().min(0).max(3600).default(45),
  /** Seconds between checks. */
  every: z.number().int().min(60).max(3600).default(120),
  lookup: z.boolean().default(true),
  searxng: z
    .string()
    .trim()
    .max(300)
    .refine((value) => !value || /^https?:\/\/[^\s@?#]+$/i.test(value))
    .transform((value) => value.replace(/\/+$/, ""))
    .default(""),
  ai: z.boolean().default(true),
  overrides: z.array(overrideSchema).max(300).default([]),
  examples: z.array(exampleSchema).max(30).default([]),
});
export type ImportConfig = z.infer<typeof configSchema>;

function mentions(title: string, terms: string[]) {
  return terms.some((term) =>
    new RegExp(
      `(^|[^\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`,
      "iu",
    ).test(title),
  );
}

function ruleMatches(rule: Rule, task: FullTodo, map: TodoistMap) {
  if (!rule.enabled || ruleProblem(rule, map)) return false;
  const labels = task.labels ?? [];
  // Exclusions win over everything else.
  if (
    labels.some((name) => rule.except.labels.includes(name)) ||
    mentions(task.content, rule.except.words) ||
    rule.except.sectionIds.includes(task.section_id ?? "")
  )
    return false;
  const name = map.labels.find(({ id }) => id === rule.labelId)?.name;
  const conditions = [
    ...(rule.sectionId ? [task.section_id === rule.sectionId] : []),
    ...(rule.projectId && !rule.sectionId
      ? [task.project_id === rule.projectId]
      : []),
    ...(name ? [labels.includes(name)] : []),
    ...(rule.priority ? [5 - (task.priority ?? 1) === rule.priority] : []),
    ...(rule.words.length ? [mentions(task.content, rule.words)] : []),
  ];
  return rule.match === "all"
    ? conditions.every(Boolean)
    : conditions.some(Boolean);
}

export type Exclusion = "shared" | "recurring" | "children";
export interface Match {
  rule: Rule;
  after: After;
  /** Set when a rule fits, but the task is one that's never imported. */
  excluded: Exclusion | null;
}

/** The first rule a task meets, in the owner's order. */
export function matchTask(
  task: FullTodo,
  config: ImportConfig,
  map: TodoistMap,
  hasOpenChildren: boolean,
): Match | null {
  const rule = config.rules.find((rule) => ruleMatches(rule, task, map));
  if (!rule) return null;
  const project = map.projects.find(({ id }) => id === task.project_id);
  return {
    rule,
    after: rule.after === "default" ? config.after : rule.after,
    excluded:
      !project || !personal(project)
        ? "shared"
        : task.due?.is_recurring
          ? "recurring"
          : hasOpenChildren
            ? "children"
            : null,
  };
}

/** Everything about a task that decides what is saved and whether it may be. */
export function fingerprint(task: FullTodo, comments: TodoComment[]) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        task.content,
        task.description ?? "",
        task.project_id,
        task.section_id ?? null,
        task.parent_id ?? null,
        [...(task.labels ?? [])].sort(),
        task.priority ?? 1,
        !!task.due?.is_recurring,
        comments.map((comment) => [
          comment.id,
          comment.content ?? "",
          comment.file_attachment?.url ??
            comment.file_attachment?.file_url ??
            comment.file_attachment?.file_name ??
            null,
        ]),
      ]),
    )
    .digest("hex");
}

/** When the owner last touched a task, as far as Todoist says. */
export function lastChanged(task: FullTodo, comments: TodoComment[]) {
  return Math.max(
    0,
    ...[
      task.updated_at,
      task.added_at,
      ...comments.map(({ posted_at }) => posted_at),
    ].map((time) => (time && Date.parse(time)) || 0),
  );
}

export function writtenIn(task: FullTodo, comments: TodoComment[]): Written {
  return {
    title: task.content,
    description: task.description ?? "",
    comments: comments.map(({ content, file_attachment: file }) => {
      // An uploaded file is private to Todoist, a linked page isn't.
      const link = file?.url ?? file?.file_url ?? "";
      const own = /^https:\/\/([\w-]+\.)*todoist\.(com|net)\//i.test(link);
      return {
        text: content ?? "",
        ...(link && !own && { link, linkText: file?.title ?? "" }),
      };
    }),
  };
}

function example(
  id: string,
  title: string,
  expected: string,
  description = "",
  comments: string[] = [],
): Example {
  const original = { title, description, comments, expected };
  return { id, enabled: true, ...original, original };
}

// Made up, so they say nothing about anyone's real list.
export const EXAMPLES: Example[] = [
  example(
    "link",
    "Try out Example Notes for meeting notes",
    "Saves the page, with your comment as the note.",
    "[Example Notes](https://example.com/?utm_source=newsletter)",
    ["This one looked the nicest"],
  ),
  example("comment", "Drawing tool", "Saves the link from the comment.", "", [
    "another good one https://example.org/draw",
  ]),
  example(
    "several",
    "Compare Alpha with Beta",
    "Saves both links, each noting what it was compared with.",
    "[Alpha](https://example.com/alpha) and [Beta](https://example.com/beta)",
  ),
  example("idea", "Check whether the shed needs a new roof", "Asks you first."),
];

/** Rules to start from, found by name in the owner's own account. */
export function suggestConfig(account: string, map: TodoistMap): ImportConfig {
  const base = { except: { labels: [], words: [], sectionIds: [] } };
  const section = map.sections.find(
    ({ name, is_archived, project_id }) =>
      !is_archived &&
      /^(add|save) to (den)?atlas$/i.test(name.trim()) &&
      map.projects.some(
        (project) => project.id === project_id && personal(project),
      ),
  );
  const tag = map.labels.find(({ name }) => name.toLowerCase() === "denatlas");
  return configSchema.parse({
    account,
    examples: EXAMPLES,
    rules: [
      ...(section
        ? [
            {
              ...base,
              id: "section",
              projectId: section.project_id,
              projectName:
                map.projects.find(({ id }) => id === section.project_id)
                  ?.name ?? "",
              sectionId: section.id,
              sectionName: section.name,
            },
          ]
        : []),
      ...(tag
        ? [{ ...base, id: "label", labelId: tag.id, labelName: tag.name }]
        : []),
    ],
  });
}
