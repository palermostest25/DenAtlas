import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

const target = new URL(process.env.DENATLAS_ORIGIN);
const token = process.env.DENATLAS_API_KEY;
if (
  target.protocol !== "https:" ||
  target.origin !== process.env.DENATLAS_ORIGIN ||
  !token
)
  throw new Error("Set a trusted HTTPS DENATLAS_ORIGIN and DENATLAS_API_KEY");
let count = 0;
for await (const line of createInterface({ input: process.stdin })) {
  try {
    const { source, externalId, text } = JSON.parse(line);
    if (
      ![source, externalId, text].every(
        (field) => typeof field === "string" && field.trim(),
      )
    )
      throw new Error();
    const hash = createHash("sha256")
      .update(JSON.stringify([source, externalId, text]))
      .digest("hex");
    const requestId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    const response = await fetch(new URL("/api/atlas", target), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ source, externalId, text, requestId }),
    });
    if (!response.ok || !(await response.json()).receiptId) throw new Error();
    count++;
  } catch {
    throw new Error(
      `Import stopped at line ${count + 1}. Check access and input; replay the spool after correction.`,
    );
  }
}
console.error(`${count} observations acknowledged`);
