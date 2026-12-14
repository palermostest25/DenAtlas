import assert from "node:assert/strict";
import test from "node:test";
import { approve, fingerprint, preview } from "./task.ts";

test("task creation requires reviewed fields and reuses the same command on retry", async () => {
  const draft = {
    title: "Compare gateways",
    project: "abc123",
    link: "https://atlas.example/dashboard/preview/record",
    date: "2026-12-24",
    labels: ["review"],
  };
  const plan = preview(draft);
  const approval = fingerprint(plan);
  const commands = new Set();
  const send: typeof fetch = async (url, options) => {
    assert.equal(url, "https://api.todoist.com/api/v1/sync");
    const [command] = JSON.parse(
      (options?.body as URLSearchParams).get("commands")!,
    );
    assert.equal(command.type, "item_add");
    assert.equal(command.args.description, draft.link);
    commands.add(command.uuid);
    return Response.json({
      sync_status: { [command.uuid]: "ok" },
      temp_id_mapping: { [command.temp_id]: "task123" },
    });
  };
  await assert.rejects(approve(plan, "", "test", send));
  await assert.rejects(
    approve(
      { ...plan, draft: { ...draft, title: "changed" } },
      approval,
      "test",
      send,
    ),
  );
  assert.equal(commands.size, 0);
  for (let attempt = 0; attempt < 2; attempt++)
    assert.equal(
      await approve(JSON.parse(JSON.stringify(plan)), approval, "test", send),
      "task123",
    );
  assert.equal(commands.size, 1);
  assert.throws(() => preview({ ...draft, date: "2026-02-30" }));
});
