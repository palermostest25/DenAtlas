import { createHash } from "node:crypto";
import { once } from "node:events";
import { id, row, rows } from "./sdk.ts";

type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

export function scope(origin: string, datasets: unknown) {
  if (!origin.startsWith("https://") || new URL(origin).origin !== origin ||
      !Array.isArray(datasets) || !datasets.length || datasets.length > 100 ||
      datasets.some(d => typeof d !== "string" || d.length > 255 ||
        !d.split("/").every((s: string) => /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(s)))) {
    throw Error("Invalid approved scope");
  }
  return { endpoint: "wss" + origin.slice(5) + "/api/current", datasets: [...new Set<string>(datasets)] };
}

export async function* inventory(account: string, token: string, approved: string[], call: Rpc, username?: string) {
  const source = "truenas:" + id(account);
  if (!token.trim() || (username && !username.trim())) throw Error("Missing credential");
  const authenticated = username
    ? row(await call("auth.login_ex", [{
        mechanism: "PASSWORD_PLAIN", username, password: token, login_options: { user_info: false },
      }])).response_type === "SUCCESS"
    : await call("auth.login_with_api_key", [token]) === true;
  if (!authenticated) throw Error("Authentication failed");
  for (const dataset of approved) {
    const result = rows(await call("pool.dataset.query", [
      [["id", "=", dataset]],
      { select: ["id", "type", "mountpoint"], extra: { flat: true, retrieve_children: false } },
    ]));
    const entry = result[0];
    if (result.length !== 1 || entry.id !== dataset || entry.type !== "FILESYSTEM" ||
        entry.mountpoint !== "/mnt/" + dataset || dataset.includes(token)) throw Error("Dataset unavailable or unexpected");
    yield { source, externalId: "dataset:" + createHash("sha256").update(dataset).digest("hex"),
      text: "TrueNAS filesystem " + dataset + "\n" + entry.mountpoint };
  }
}

async function main() {
  const { endpoint, datasets } = scope(process.env.TRUENAS_ORIGIN ?? "", JSON.parse(process.env.TRUENAS_DATASETS ?? "[]"));
  const socket = new WebSocket(endpoint);
  let sequence = 0;
  const receive = async (event: string) => {
    const signal = AbortSignal.timeout(15000);
    return new Promise<MessageEvent>((resolve, reject) => {
      const controller = new AbortController();
      const done = () => { controller.abort(); reject(Error("Connection failed")); };
      const options = { signal: controller.signal };
      signal.addEventListener("abort", done, options);
      socket.addEventListener("close", done, options);
      socket.addEventListener("error", done, options);
      socket.addEventListener(event, message => { controller.abort(); resolve(message as MessageEvent); }, options);
    });
  };
  try {
    await receive("open");
    const call: Rpc = async (method, params) => {
      const id = String(++sequence);
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      const { data } = await receive("message");
      if (typeof data !== "string" || data.length > 65536) throw Error("Invalid message");
      const reply = row(JSON.parse(data));
      if (reply.jsonrpc !== "2.0" || reply.id !== id || reply.error) throw Error("RPC failed");
      return reply.result;
    };
    for await (const item of inventory(process.argv[2], process.env.DENATLAS_TRUENAS_TOKEN ?? "", datasets, call, process.env.TRUENAS_USERNAME)) {
      if (!process.stdout.write(JSON.stringify(item) + "\n")) await once(process.stdout, "drain");
    }
  } finally {
    socket.close();
  }
}

if (import.meta.main) main().catch(() => {
  console.error("Inventory failed. Check approved datasets, TLS, API version and read access.");
  process.exitCode = 1;
});
