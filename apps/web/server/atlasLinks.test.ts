import { describe, expect, test } from "vitest";

import { cleanUrl, findLinks, linkUse, plainText } from "./atlasLinks";

const urls = (text: string) => findLinks(text).map((link) => link.url);

describe("finding links", () => {
  test("never keeps the Markdown around them", () => {
    expect(
      urls(
        "[A](https://a.example/tool/) and [B](https://b.example/#features).\n" +
          "**https://c.example/x** (https://d.example/y) <https://e.example/>",
      ),
    ).toEqual([
      "https://a.example/tool/",
      "https://b.example/#features",
      "https://c.example/x",
      "https://d.example/y",
      "https://e.example/",
    ]);
  });

  test("keeps balanced brackets, queries, deep links and fragments", () => {
    for (const url of [
      "https://en.example/wiki/Rust_(programming_language)",
      "https://shop.example/item?id=4&size=m#reviews",
      "https://github.com/owner/repo/tree/main/mods/set_recorder",
      "https://makerworld.com/en/models/123-stand?from=search#profileId-456",
      "https://youtube.com/watch?v=abc&t=90",
    ]) {
      expect(urls(`See ${url}.`)).toEqual([url]);
      expect(urls(`[words](${url})`)).toEqual([url]);
    }
  });

  test("drops tracking, and follows wrapped links", () => {
    expect(cleanUrl("https://a.example/?utm_source=x&id=1&fbclid=2")).toBe(
      "https://a.example/?id=1",
    );
    expect(cleanUrl("https://a.example/app/?ref=reddit")).toBe(
      "https://a.example/app/",
    );
    expect(cleanUrl("https://github.com/o/r/blob/x?ref=dev")).toContain("ref=");
    expect(cleanUrl("https://youtu.be/abc?si=track&t=5")).toBe(
      "https://youtu.be/abc?t=5",
    );
    expect(cleanUrl("https://a.example/#:~:text=hi")).toBe(
      "https://a.example/",
    );
    expect(
      cleanUrl("https://www.google.com/url?q=https://b.example/p&sa=D"),
    ).toBe("https://b.example/p");
    expect(cleanUrl("javascript:alert(1)")).toBeNull();
  });

  test("lists each link once, with words that say something", () => {
    expect(
      findLinks(
        "[Original Safari tab](https://a.example/) https://a.example/\n[Alpha - notes](https://a.example/)",
      ),
    ).toEqual([{ url: "https://a.example/", text: "Alpha - notes" }]);
  });
});

test("tells what a link is good for", () => {
  expect(linkUse("https://a.example/tool")).toBe("save");
  expect(linkUse("https://www.google.com/search?q=tool")).toBe("search");
  expect(linkUse("https://www.google.com.au/search?q=tool")).toBe("search");
  expect(linkUse("https://duckduckgo.com/?q=tool")).toBe("search");
  expect(linkUse("https://mail.google.com/mail/u/0/#all/1")).toBe("aside");
  for (const url of [
    "http://192.168.1.4/",
    "http://nas.local/",
    "https://me:pw@a.example/",
    "https://a.example/file?X-Amz-Signature=abc",
    "https://a.example/cb?code=1&state=2",
    "https://a.example/oauth/authorize?client_id=1",
    "https://a.example/#access_token=abc",
  ])
    expect(linkUse(url)).toBe("private");
});

test("reads as plain words", () => {
  expect(
    plainText("**Try** [Tool (beta)](https://a.example/x_(y)) https://b.co/"),
  ).toBe("Try Tool (beta)");
});
