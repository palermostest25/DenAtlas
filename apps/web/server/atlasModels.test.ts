import { afterEach, expect, it, vi } from "vitest";
import {
  best,
  complete,
  modelConfig,
  models,
  options,
  route,
  sensitive,
} from "./atlasModels";

const primary = {
  base: "https://one.example/v1",
  key: "fixture-secret",
  host: "one.example",
  model: "primary",
};
const backup = {
  base: "https://two.example/v1",
  key: "fixture-backup",
  host: "two.example",
  model: "openrouter/free",
};
const signal = new AbortController().signal;
afterEach(() => vi.unstubAllGlobals());
it("allows explicit private network opt-in only and never sends apparent credentials", () => {
  const value = {
    origin: "http://192.168.1.10:8317/v1",
    detail: "auto",
    key: "test",
  };
  expect(modelConfig(value)).toBeNull();
  expect(modelConfig({ ...value, lan: true })?.model).toBe("auto");
  for (const host of [
    "169.254.169.254",
    "127.0.0.1",
    "example.org",
    "172.32.0.1",
  ]) {
    expect(
      modelConfig({ ...value, origin: "http://" + host, lan: true }),
    ).toBeNull();
  }
  expect(sensitive("my api_key: test")).toBe(true);
  // A line break in JSON must not hide the word after it
  expect(sensitive(JSON.stringify({ text: "note\npassword: test" }))).toBe(
    true,
  );
});
it("filters catalogs, respects free mode and isolates cached credentials", async () => {
  const fetcher = vi.fn().mockImplementation(() =>
    Response.json({
      data: [
        { id: "gpt-image-2" },
        { id: "text-embedding-3" },
        { id: "gemini-flash" },
        { id: "gpt-6.3-astra" },
        { id: "gemini-flash" },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const ids = await models(primary, signal);
  expect(ids).toEqual(["gemini-flash", "gpt-6.3-astra"]);
  expect(best(ids, "quality", primary.host)).toBe("gpt-6.3-astra");
  expect(best(ids, "speed", primary.host)).toBe("gemini-flash");
  expect(best(ids, "free", primary.host)).toBeUndefined();
  expect(
    best(["openrouter/auto", "openrouter/free"], "free", "openrouter.ai"),
  ).toBe("openrouter/free");
  await models(primary, signal);
  await models({ ...primary, key: "different" }, signal);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("moves past exhausted quota, remembers cooldown and sends only the matching provider key", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockImplementation(() =>
      Response.json({ choices: [{ message: { content: "result [1]" } }] }),
    );
  vi.stubGlobal("fetch", fetcher);
  const ask = () =>
    route([primary, backup], options.parse({}), signal, (target, s) =>
      complete(target, "system", "sample", s, 200),
    );
  expect(await ask()).toMatchObject({
    model: "openrouter/free",
    fallback: true,
    attempts: 2,
  });
  expect(await ask()).toMatchObject({ model: "openrouter/free", attempts: 1 });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
    [primary.base, backup.base, backup.base].map(
      (base) => base + "/chat/completions",
    ),
  );
  expect(fetcher.mock.calls[1][1].headers.Authorization).toBe(
    "Bearer " + backup.key,
  );
  expect(fetcher.mock.calls[1][1].redirect).toBe("error");
});
it("disabled fallbacks and cancelled requests never contact another provider", async () => {
  const run = vi.fn().mockRejectedValue(new Error());
  await route(
    [{ ...primary, model: "only" }, backup],
    options.parse({ fallback: false }),
    signal,
    run,
  );
  expect(run).toHaveBeenCalledTimes(1);
  await route([primary, backup], options.parse({}), AbortSignal.abort(), run);
  expect(run).toHaveBeenCalledTimes(1);
});
