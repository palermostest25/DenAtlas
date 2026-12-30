import { z } from "zod";

// Ids are made anew when a backup is restored, so a copy goes by the save it
// came from and its own link or title.
const copy = z.strictObject({
  requestId: z.uuid(),
  url: z.string().max(4000).nullable(),
  title: z.string().max(500),
});
export type CopyRef = z.infer<typeof copy>;

/** What the owner decided about their library, one line of a backup each. */
export const decisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("group"),
    copies: z.array(copy).min(2).max(500),
    lead: copy.nullable(),
  }),
  z.strictObject({ decision: z.literal("separate"), a: copy, b: copy }),
  z.strictObject({
    decision: z.literal("statement"),
    copy,
    requestId: z.uuid(),
    kind: z.enum(["opinion", "deploy", "homelab"]),
    value: z
      .enum(["love", "like", "meh", "dislike", "undeployed", "in", "out"])
      .nullable(),
    scope: z.string().max(80),
    versus: z.string().max(120).nullable(),
    words: z.string().max(2000),
    origin: z.string().max(40),
    revision: z.number().int().min(0),
    state: z.enum(["current", "past", "cleared", "undone", "review"]),
    endedBy: z.string().max(64).nullable(),
    createdAt: z.iso.datetime(),
  }),
  z.strictObject({
    decision: z.literal("relation"),
    a: copy,
    b: copy,
    kind: z.string().max(40),
    why: z.string().max(500),
    state: z.enum(["current", "rejected"]),
    seenAt: z.iso.datetime(),
  }),
  z.strictObject({
    decision: z.literal("tag"),
    tag: z.string().min(1).max(40),
    becomes: z.string().max(40).nullable(),
  }),
  z.strictObject({
    decision: z.literal("settings"),
    group: z.boolean(),
    enrich: z.boolean(),
  }),
]);
export type Decision = z.infer<typeof decisionSchema>;
