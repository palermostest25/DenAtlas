import { afterEach, expect, it, vi } from "vitest";

import { atlasClient, captureSchema } from "./atlas";

const api = atlasClient({
  address: "https://example.test/",
  apiKey: "synthetic",
  customHeaders: { "X-Scope": "demo" },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("encodes search terms and preserves the signed-in server headers", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ records: [] }));
  vi.stubGlobal("fetch", fetch);
  expect(await api.search("A & B?", new AbortController().signal)).toEqual([]);
  expect(fetch).toHaveBeenCalledWith(
    "https://example.test/api/atlas?q=A%20%26%20B%3F",
    expect.objectContaining({
      method: "GET",
      headers: { Authorization: "Bearer synthetic", "X-Scope": "demo" },
    }),
  );
});

it("replays the original capture after failure and undoes its receipt", async () => {
  const receipt = { receiptId: "1", tasks: ["proposal"], count: 1 };
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const draft = {
    text: " A + B ",
    why: "test",
    requestId: crypto.randomUUID(),
  };
  await expect(api.capture(draft)).rejects.toThrow("offline");
  const restored = captureSchema.parse(JSON.parse(JSON.stringify(draft)));
  expect(await api.capture(restored)).toEqual(receipt);
  expect(fetch.mock.calls[1][1].body).toEqual(fetch.mock.calls[0][1].body);
  await api.undo(receipt.receiptId);
  expect(fetch.mock.calls[2][1]).toMatchObject({
    method: "DELETE",
    body: JSON.stringify({ receiptId: "1" }),
  });
});

it("reports server errors and rejects incompatible results", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: "Denied" }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ records: [{}] }));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  await expect(api.search("", signal)).rejects.toThrow("Denied");
  await expect(api.search("", signal)).rejects.toThrow();
});
