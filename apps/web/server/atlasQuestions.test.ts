import { describe, expect, test } from "vitest";

import { periodOf, readQuestion, readRecall } from "./atlasQuestions";

const now = Date.parse("2026-12-30T05:00:00Z");
const read = (text: string, prior = false) =>
  readQuestion(text, { prior, now, timezone: "Australia/Perth" });

describe("a new question", () => {
  test.each([
    [
      "how many homelab related things have i not deployed",
      { homelab: true, statuses: ["undeployed"] },
    ],
    [
      "What have I starred on GitHub that I could self-host but haven’t tried?",
      { homelab: true, starred: true, statuses: ["undeployed", "unknown"] },
    ],
    [
      "How many different apps am I running across all hosts?",
      { from: "network", statuses: ["running"] },
    ],
    [
      "Which monitoring tools are installed but stopped?",
      { from: "network", topic: ["monitoring"], statuses: ["stopped"] },
    ],
    [
      "What’s on my Todoist deployment list that’s already running?",
      { from: "network", todo: "open", statuses: ["running"] },
    ],
    [
      "Which projects in my atlas have no deployment evidence?",
      { homelab: true, statuses: ["unknown"] },
    ],
    [
      "How many projects did I deploy this month?",
      {
        from: "network",
        since: "2026-11-30T16:00:00.000Z",
        until: "2026-12-31T16:00:00.000Z",
      },
    ],
    [
      "Which tools did I love but never deploy?",
      { opinions: ["love"], statuses: ["undeployed"] },
    ],
    ["What did I say was meh and why?", { opinions: ["meh"] }],
    ["Which one did I say was meh?", { opinions: ["meh"] }],
    ["Which apps did I change my mind about?", { opinions: ["changed"] }],
    [
      "Of the ones I liked, how many are running on Arcane?",
      { opinions: ["love", "like"], statuses: ["running"], where: "arcane" },
    ],
    [
      "how many homelab tools I liked have I not deployed?",
      { homelab: true, opinions: ["love", "like"], statuses: ["undeployed"] },
    ],
    ["how many homelab tools I loved", { homelab: true, opinions: ["love"] }],
    ["how many monitoring tools do I have", { topic: ["monitoring"] }],
    [
      "how many containers do i have on arcane",
      { from: "network", unit: "instances", where: "arcane" },
    ],
    [
      "what isn't running",
      {
        homelab: true,
        statuses: ["stopped", "removed", "undeployed"],
      },
    ],
    [
      "which homelab projects are not currently deployed",
      { homelab: true, statuses: ["undeployed", "removed"] },
    ],
    [
      "what can i still try",
      { homelab: true, statuses: ["undeployed", "unknown"] },
    ],
  ])("%s", (text, plan) => {
    const found = read(text);
    expect(found?.follows).toBe(false);
    expect(found?.plan).toEqual(plan);
  });

  test("alternatives name what they are to", () => {
    expect(read("What alternatives to Rackward have I saved?")).toMatchObject({
      like: "rackward",
      plan: {},
    });
  });
});

describe("a follow-up", () => {
  test.each([
    ["only monitoring tools", { topic: ["monitoring"] }],
    ["which have a task in Todoist?", { todo: "any" }],
    [
      "what’s already running on Arcane?",
      { statuses: ["running"], where: "arcane" },
    ],
    ["How many containers is that?", { unit: "instances" }],
    [
      "Exclude archived repos and group by category.",
      { archived: false, group: "category" },
    ],
    ["Which are already installed?", { statuses: ["running", "stopped"] }],
    ["what about backup", { topic: ["backup"] }],
    ["include borderline ones", { borderline: true }],
  ])("%s", (text, plan) => {
    const found = read(text, true);
    expect(found?.follows).toBe(true);
    expect(found?.plan).toEqual(plan);
  });

  test("which ones is the same list again", () => {
    expect(read("which ones?", true)).toMatchObject({ same: true });
    expect(read("which ones?")).toBeNull();
  });

  test("a whole new question starts over", () => {
    expect(
      read("How many different apps am I running across all hosts?", true),
    ).toMatchObject({ follows: false });
    expect(
      read("Which projects in my atlas have no deployment evidence?", true),
    ).toMatchObject({ follows: false });
  });
});

describe("something else", () => {
  test.each([
    "hey what's the service I'm running for 2FA",
    "what's the service I'm running for 2FA",
    "what was that transcription app I loved?",
    "how many links have I saved about docker",
    "docker monitoring",
    "what is rackward",
    "which tool dims macos displays",
    "what do I need to do today",
    "homelab",
    "running shoes",
    "what is on proxmox?",
  ])("%s", (text) => {
    expect(read(text)).toBeNull();
  });
});

test("a clue about what the owner thought narrows a search", () => {
  expect(readRecall("what was that transcription app I loved?")).toEqual({
    q: "transcription",
    opinions: ["love"],
  });
  expect(readRecall("the transcription tool I liked best")).toMatchObject({
    q: "transcription",
    opinions: ["love", "like", "noted"],
  });
  expect(readRecall("docker monitoring")).toBeNull();
});

test("months start at midnight where the owner lives", () => {
  expect(periodOf("last month", now, "Australia/Perth")).toEqual({
    since: "2026-10-31T16:00:00.000Z",
    until: "2026-11-30T16:00:00.000Z",
  });
  expect(periodOf("this month", now, "America/New_York")?.since).toBe(
    "2026-12-01T05:00:00.000Z",
  );
});
