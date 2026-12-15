import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

it("keeps scoped keys encrypted and requires a new key to change a destination", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-settings-"));
  vi.doMock("@karakeep/shared/config", () => ({
    default: { dataDir: dir, signingSecret: () => "test only" },
  }));
  try {
    const { save, settings, publicSettings } = await import("./atlasSetup");
    const entry = {
      origin: "https://fixture.example/v1",
      detail: "fixture",
      key: "synthetic-private",
    };
    save("owner", "assistant", entry);
    expect(settings("owner").assistant).toEqual(entry);
    expect(settings("another")).toEqual({});
    expect(JSON.stringify(publicSettings("owner"))).not.toContain(entry.key);
    expect(
      readFileSync(join(dir, readdirSync(dir)[0])).includes(entry.key),
    ).toBe(false);
    expect(() =>
      save("owner", "assistant", {
        ...entry,
        origin: "https://other.example",
        key: "",
      }),
    ).toThrow();
    expect(() =>
      save("owner", "assistant", { ...entry, origin: "http://other.example" }),
    ).toThrow();
    save("owner", "assistant", {
      ...entry,
      options: {
        home: true,
        expand: true,
        citations: 5,
        timeout: 18,
        tokens: 700,
        style: "brief",
        scope: "personal",
        preference: "quality",
        fallback: true,
        additional: "",
        instructions: "",
      },
    } as Parameters<typeof save>[2]);
    const loaded = settings("owner").assistant;
    expect(loaded?.options?.ingest).toBe(true);
    expect(loaded?.options?.schemaPlanning).toBe(true);
    expect(loaded?.options?.compactContext).toBe(true);
    save("owner", "assistant", null);
    expect(settings("owner")).toEqual({});
  } finally {
    vi.doUnmock("@karakeep/shared/config");
    rmSync(dir, { recursive: true, force: true });
  }
});
