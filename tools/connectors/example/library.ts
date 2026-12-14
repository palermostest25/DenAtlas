import { createHmac, timingSafeEqual } from "node:crypto";
import { id, row, rows, run, text, type Connector, type Row } from "../sdk.ts";

function book(entry: Row) {
  return { externalId: id(entry.isbn), text: text(entry.title, entry.author) };
}

export const library: Connector = {
  id: "library", name: "Library", sdk: 1, version: "1.0.0", resources: ["books"],
  origin: null, auth: "none", routes: [/^\/books$/],
  async *sync(host) {
    for (let page = 1; ; page++) {
      const result = row(await host.get("/books", { page: String(page) }));
      yield* rows(result.books).map(book);
      if (!result.more) break;
    }
  },
};

export function webhook(body: Buffer, signature: string, key: string) {
  if (!key || body.length > 65536 || !/^[a-f0-9]{64}$/.test(signature)) throw Error("Invalid webhook");
  const mac = createHmac("sha256", key).update(body).digest();
  if (!timingSafeEqual(mac, Buffer.from(signature, "hex"))) throw Error("Invalid signature");
  const event = row(JSON.parse(body.toString("utf8")));
  if (typeof event.time !== "number" || Math.abs(Date.now() - event.time) > 300000) throw Error("Stale event");
  return { eventId: id(event.id), item: book(row(event.book)) };
}

if (import.meta.main) {
  run(library, { account: "local", origin: process.env.LIBRARY_ORIGIN }).catch(() => {
    console.error("Library sync failed");
    process.exitCode = 1;
  });
}
