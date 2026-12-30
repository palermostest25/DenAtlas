import { describe, expect, test } from "vitest";

import { readFeedback } from "./atlasFeedback";

/** Name or pointer, then value@scope for each part. */
function read(text: string) {
  const found = readFeedback(text);
  if (!found) return null;
  const { about, parts } = found;
  return [
    about.by === "name"
      ? about.name
      : about.by === "place"
        ? about.place
        : "it",
    ...parts.map(
      ({ value, scope, versus }) =>
        `${value === undefined ? "note" : value}${scope ? `@${scope}` : ""}${versus ? `>${versus}` : ""}`,
    ),
  ].join(" | ");
}

describe("an opinion", () => {
  test.each([
    ["TranscriptionSuite is SOOO good", "TranscriptionSuite | love"],
    [
      "this is SOOO good for local transcription",
      "it | love@local transcription",
    ],
    ["This one’s meh", "it | meh"],
    ["meh", "it | meh"],
    ["love it", "it | love"],
    ["Love it!", "it | love"],
    ["The second one was actually great", "2 | love"],
    ["actually the second one is great now", "2 | love"],
    [
      "It’s great for local transcription but slow on my laptop",
      "it | love@local transcription",
    ],
    ["Love the app, hate the subscription", "it | love | dislike@subscription"],
    [
      "TranscriptionSuite is amazing but the price is terrible",
      "TranscriptionSuite | love | dislike@price",
    ],
    [
      "I prefer Rave over Whisper Web for DJ prep",
      "Rave | note@DJ prep>Whisper Web",
    ],
    ["Rave is way better than Plex", "Rave | note>Plex"],
    ["Actually, that’s meh now", "it | meh"],
    ["Rackward is not bad", "Rackward | like"],
    ["Rackward isn't great", "Rackward | meh"],
    ["Rackward is not good", "Rackward | dislike"],
    ["Rackward is not that good", "Rackward | meh"],
    ["I don't like Rackward", "Rackward | dislike"],
    ["i really like NameChanger", "NameChanger | love"],
    ["I like NameChanger", "NameChanger | like"],
    ["NameChanger works really well", "NameChanger | love"],
    ["NameChanger is a pretty good tool", "NameChanger | like"],
    ["I tried Rackward and it's meh", "Rackward | meh"],
    ["Rackward: meh", "Rackward | meh"],
    ["rate Rackward 9/10", "Rackward | love"],
    ["Rackward is slow but amazing", "Rackward | love"],
    ["it was great but now it's terrible", "it | dislike"],
    [
      "It is great for notes and terrible for tasks",
      "it | love@notes | dislike@tasks",
    ],
    ['"Bike NYC" is awesome', "Bike NYC | love"],
    ["hated it", "it | dislike"],
    ["that sucks", "it | dislike"],
    ["NameChanger is great and fast", "NameChanger | love"],
  ])("%s", (text, expected) => {
    expect(read(text)).toBe(expected);
  });
});

describe("not an opinion", () => {
  test.each([
    "Is it good?",
    "is TranscriptionSuite any good",
    "someone said it was good",
    "Apparently Rackward is amazing",
    'My mate said "this is SOOO good"',
    'The readme says it is "the best"',
    "Reviews are great",
    "Rackward might be good",
    "I think Rackward looks great",
    "Which one did I say was meh?",
    "which one did i say was meh",
    "what was that transcription app I loved",
    "best docker ui",
    "good monitoring tools",
    "tools like Rackward",
    "like Rackward but for macs",
    "add buy good coffee to my list",
    "how many homelab tools I liked have I not deployed",
    "docker",
    "ok",
    "great",
    "I want a great transcription app",
    "2fa service",
    "is there a good dns server",
    "nice",
  ])("%s", (text) => {
    expect(read(text)).toBeNull();
  });
});
