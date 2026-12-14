import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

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
