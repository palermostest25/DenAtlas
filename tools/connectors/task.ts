import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { id, row } from "./sdk.ts";

function content(value: unknown, limit: number) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > limit ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    throw Error("Invalid task field");
  return value;
}

export function preview(input: unknown) {
  const draft = row(input);
  const link = new URL(content(draft.link, 2048));
  if (
    link.protocol !== "https:" ||
    link.username ||
    link.password ||
    link.search ||
    link.hash ||
    !/^\/dashboard\/preview\/[a-zA-Z0-9_-]+$/.test(link.pathname)
  )
    throw Error("Expected an HTTPS bookmark permalink");
  const priority = draft.priority ?? 1;
  if (
    typeof priority !== "number" ||
    !Number.isInteger(priority) ||
    priority < 1 ||
    priority > 4
  )
    throw Error("Invalid priority");
  const date = draft.date === undefined ? undefined : content(draft.date, 10);
  if (
    date &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      new Date(date).toISOString().slice(0, 10) !== date)
  )
    throw Error("Invalid calendar date");
  const labels = draft.labels ?? [];
  if (!Array.isArray(labels) || labels.length > 20)
    throw Error("Invalid labels");
  const args = {
    content: content(draft.title, 500),
    description: [
      draft.description === undefined ? "" : content(draft.description, 2000),
      link.href,
    ]
      .filter(Boolean)
      .join("\n"),
    project_id: id(draft.project),
    section_id: draft.section === undefined ? undefined : id(draft.section),
    priority,
    labels: labels.map((label) => content(label, 60)),
    due: date ? { date } : undefined,
  };
  return { uuid: randomUUID(), temp_id: randomUUID(), draft, args };
}

export function fingerprint(plan: unknown) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

export async function approve(
  input: unknown,
  confirmation: string,
  token: string,
  send = fetch,
) {
  const saved = row(input);
  const plan = {
    ...preview(saved.draft),
    uuid: id(saved.uuid),
    temp_id: id(saved.temp_id),
  };
  if (
    !token ||
    ![plan.uuid, plan.temp_id].every((value) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        value,
      ),
    ) ||
    confirmation !== fingerprint(plan) ||
    JSON.stringify(saved.args) !== JSON.stringify(plan.args)
  )
    throw Error("Confirmation mismatch");
  const { uuid, temp_id, args } = plan;
  const response = await send("https://api.todoist.com/api/v1/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      commands: JSON.stringify([{ type: "item_add", uuid, temp_id, args }]),
    }),
  });
  if (!response.ok) throw Error("Check task status before retry");
  const result = row(await response.json());
  if (row(result.sync_status)[uuid] !== "ok")
    throw Error("Task not acknowledged");
  return id(row(result.temp_id_mapping)[temp_id]);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [action, file, argument] = process.argv.slice(2);
  try {
    const input: unknown = JSON.parse(await readFile(file, "utf8"));
    if (action === "preview") {
      const plan = preview(input);
      await writeFile(argument, JSON.stringify(plan), {
        flag: "wx",
        mode: 0o600,
      });
      console.log(JSON.stringify(plan.args, null, 2), fingerprint(plan));
    } else if (
      action === "confirm" &&
      process.env.DENATLAS_TODOIST_WRITE_TOKEN
    ) {
      const task = await approve(
        input,
        argument,
        process.env.DENATLAS_TODOIST_WRITE_TOKEN,
      );
      console.log(`https://app.todoist.com/app/task/${task}`);
    } else throw Error();
  } catch {
    console.error(
      "Not confirmed. Check inputs, scope and Todoist state before retrying the same plan.",
    );
    process.exitCode = 1;
  }
}
