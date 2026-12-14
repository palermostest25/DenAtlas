import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const origin = "http://localhost:8080";
const headers = { Origin: origin, "Content-Type": "application/json" };
const api = `${origin}/api/atlas`;
assert.equal((await fetch(api)).status, 401);
const identity = {
  email: `${randomUUID()}@example.org`,
  password: randomUUID(),
  name: "Smoke",
};
const signup = await fetch(`${origin}/api/auth/sign-up/email`, {
  method: "POST",
  headers,
  body: JSON.stringify(identity),
});
assert.ok(signup.ok, `signup failed: ${signup.status}`);
headers.Cookie = signup.headers
  .getSetCookie()
  .map((cookie) => cookie.split(";")[0])
  .join("; ");
const body = JSON.stringify({
  requestId: randomUUID(),
  text: "Affordable inference https://gateway.example\nhttps://second.example\nTodo: evaluate",
  why: "Prepaid trial",
});
const post = await fetch(api, { method: "POST", headers, body });
assert.equal(post.status, 200);
const receipt = await post.json();
assert.equal(receipt.count, 2);
assert.equal(receipt.tasks.length, 1);
const query = async () =>
  (await (await fetch(`${api}?q=cheap`, { headers })).json()).records;
assert.equal((await query())[0].receiptId, receipt.receiptId);
assert.equal(
  (
    await fetch(api, {
      method: "DELETE",
      headers,
      body: JSON.stringify({ receiptId: receipt.receiptId }),
    })
  ).status,
  200,
);
assert.deepEqual(await query(), []);

if (
  process.env.GITHUB_ACTIONS === "true" &&
  process.env.DENATLAS_RESTORE_DRILL === "true"
) {
  const capture = await fetch(api, { method: "POST", headers, body });
  assert.equal(capture.status, 200);
  const saved = await capture.json();
  const root = mkdtempSync(join(tmpdir(), "atlas-drill-"));
  const key = join(root, "key");
  writeFileSync(key, randomBytes(32), { mode: 0o600 });
  const backups = join(root, "backups");
  const restored = join(root, "restored");
  mkdirSync(backups);
  const run = (...args) =>
    execFileSync(
      "python3",
      ["maintenance.py", ...args, "--key", key, "--apply"],
      { cwd: "deploy", stdio: "inherit" },
    );
  run("backup", backups);
  run("restore", restored, "--archive", join(backups, readdirSync(backups)[0]));
  copyFileSync("deploy/compose.yaml", join(restored, "compose.yaml"));
  const compose = (...args) =>
    execFileSync("docker", ["compose", "-p", "atlas-drill", ...args], {
      cwd: restored,
      env: {
        ...process.env,
        DENATLAS_PORT: "18080",
        NEXTAUTH_URL: "http://localhost:18080",
      },
      stdio: "inherit",
    });
  try {
    compose("up", "-d", "--wait", "--wait-timeout", "180");
    const recovered = await fetch("http://localhost:18080/api/atlas?q=cheap", {
      headers: { Cookie: headers.Cookie },
    });
    assert.equal(recovered.status, 200);
    assert.equal(
      (await recovered.json()).records[0].receiptId,
      saved.receiptId,
    );
    console.log(
      "Restored the original session and capture in a fresh Compose project.",
    );
  } finally {
    compose("down");
  }
}
