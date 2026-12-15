import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("HTML snapshot retains nested source context without importing script URLs or credentials", (t) => {
  const root = mkdtempSync(join(tmpdir(), "atlas-bookmarks-"));
  t.after(() => rmSync(root, { recursive: true }));
  const file = join(root, "export.html");
  writeFileSync(file, [
    "<DL><p><DT><H3>A &amp; B</H3><DL><DT><H3>音楽</H3><DL>",
    '<DT><A HREF="https://music.example/?a=1&amp;b=2" ADD_DATE="120">Mix</A>',
    "<DD>old https://label.example</DL>",
    '<DT><A HREF="https://music.example/?a=1&amp;b=2">Other</A>',
    '<DT><A HREF="javascript:alert(1)">no</A>',
    '<DT><A HREF="https://user:pass@host/">no</A>',
    '<DT><A HREF="https://host/?token=hidden">no</A></DL></DL>',
  ].join("\n"));
  const read = () => spawnSync("python3", [fileURLToPath(new URL("./bookmarks.py", import.meta.url)),
    "firefox", "laptop", file], { encoding: "utf8" });
  const result = read();
  assert.equal(result.status, 0);
  assert.equal(read().stdout, result.stdout);
  assert.match(result.stderr, /skipped 3/);
  const records = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(records.length, 2);
  assert.equal(records[0].source, "bookmarks:firefox:laptop");
  assert.equal(records[0].text, "https://music.example/?a=1&b=2 Mix\nFolder: A & B / 音楽\nADD_DATE: 120\nNote: old https[:]//label.example");
  assert.equal(records[1].text, "https://music.example/?a=1&b=2 Other\nFolder: A & B");
  assert.notEqual(records[0].externalId, records[1].externalId);
});
